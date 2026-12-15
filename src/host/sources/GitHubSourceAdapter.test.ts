import { makeGitHubAccount } from "../github/GitHubAccount";
import { describe, expect } from "vitest";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  type GitHubApi,
  type GitHubRestInput,
  type GitHubRestResponse,
  GitHubApiNotFoundError,
  SourceAccount,
  PinnedGitHubCredential,
} from "@nodex/agent-runtime/github-source";
import {
  makeGitHubSourceAdapter,
  responseDelay,
  overlapStart,
  nextPage,
  type ExternalThread,
  type PollInput,
  type PollResult,
  type Position,
  type Source,
} from "./GitHubSourceAdapter";
const boundary = Date.parse("2026-11-05T00:00:00Z");
const user = { login: "alice", id: 1, type: "User" };
const repository = { id: "10", name: "alice/repo", enabled: true };
const source: Source = {
  id: "github",
  kind: "github",
  library_id: "library",
  revision: 1,
  enabled: true,
  enabled_at_ms: boundary,
  config: {
    host: "github.com",
    account_login: "alice",
    account_id: "1",
    credential_ref: "gh:github.com:alice",
    repositories: [repository],
    discovery: { assigned: true, review_requests: true, mentions: true },
  },
};
const position: Position = {
  source_id: "github",
  partition: "repo:10",
  revision: 0,
  baseline: false,
  cursor: { baseline_at_ms: boundary, watermark_ms: boundary, validators: {}, continuation: null },
  next_poll_at_ms: 0,
  consecutive_failures: 0,
};
const pr = {
  id: 101,
  number: 7,
  title: "Work",
  state: "open",
  html_url: "https://github.com/alice/repo/pull/7",
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-11-05T00:00:10Z",
  user,
  pull_request: {},
  head: { sha: "abc" },
  draft: false,
};
const event = (id: number) => ({
  id,
  body: `Comment ${id}`,
  user,
  created_at: "2026-11-05T00:00:10Z",
  updated_at: "2026-11-05T00:00:10Z",
});
const response = (
  body: unknown,
  headers: Record<string, string> = {},
  status = 200,
): GitHubRestResponse => ({
  status,
  body: JSON.stringify(body),
  headers,
  truncated: false,
  invalidUtf8: false,
});
const fake = Effect.fnUntraced(function* (
  handler?: (input: GitHubRestInput) => GitHubRestResponse | GitHubApiNotFoundError,
  repositoryId = 10,
  suites: () => unknown[] = () => [],
) {
  const requests: GitHubRestInput[] = [];
  const pins: string[] = [];
  const accounts: (string | undefined)[] = [];
  const api: GitHubApi["Service"] = {
    credential: () =>
      Effect.gen(function* () {
        accounts.push(yield* SourceAccount);
        return { token: Redacted.make("private-token"), fingerprint: "digest" };
      }),
    graphql: () => Effect.die("Unexpected GraphQL"),
    rest: (input) =>
      Effect.gen(function* () {
        requests.push(input);
        const pin = yield* PinnedGitHubCredential;
        if (pin) pins.push(pin.host);
        if (input.path === "user") return response(user);
        if (input.path === "repos/alice/repo")
          return response({ id: repositoryId, full_name: "alice/repo" });
        if (input.path.includes("/check-suites"))
          return response({ total_count: suites().length, check_suites: suites() });
        const answer = handler?.(input) ?? response([]);
        if (answer instanceof GitHubApiNotFoundError) return yield* answer;
        return answer;
      }),
  };
  return {
    api,
    adapter: makeGitHubSourceAdapter(api, yield* makeGitHubAccount(api)),
    requests,
    pins,
    accounts,
  };
});
const input = ({ stored, ...patch }: Partial<PollInput> = {}): PollInput => ({
  source,
  repository,
  position,
  known: [],
  stored: stored ?? (() => Effect.succeed([])),
  pullRequestNumbers: [7],
  nowMs: boundary + 20000,
  ...patch,
});
describe("GitHub Source polling", () => {
  it.effect(
    "walks all pages, overlaps comment reads, includes bodyless reviews and quarantines malformed items",
    () =>
      Effect.gen(function* () {
        const f = yield* fake(({ path }) => {
          if (path.startsWith("search/"))
            return response({ total_count: 1, incomplete_results: false, items: [pr] });
          if (path === "repos/alice/repo/pulls/7")
            return response(pr, { etag: '"pr"', "x-poll-interval": "120" });
          if (path.includes("issues/7/comments") && !path.includes("page=2"))
            return response([event(1), { bad: true }], {
              link: '<https://api.github.com/repos/alice/repo/issues/7/comments?page=2>; rel="next"',
            });
          if (path.includes("comments?page=2")) return response([event(2)]);
          if (path.includes("/reviews?"))
            return response([
              { id: 3, user, state: "APPROVED", body: "", submitted_at: "2026-11-05T00:00:12Z" },
            ]);
          if (path.includes("/check-runs"))
            return response({
              check_runs: [
                {
                  id: 4,
                  status: "completed",
                  conclusion: "failure",
                  completed_at: "2026-11-05T00:00:13Z",
                },
              ],
            });
          return response([]);
        });
        const result = yield* f.adapter.poll(
          input({
            position: {
              ...position,
              baseline: true,
              cursor: { ...position.cursor, watermark_ms: boundary + 10000 },
            },
          }),
        );
        expect(result.triggers.filter((t) => t.kind === "comment")).toHaveLength(2);
        expect(result.triggers.find((t) => t.kind === "review")?.metadata).toMatchObject({
          state: "APPROVED",
        });
        expect(result.quarantine).toHaveLength(1);
        expect(result.delayMs).toBe(120000);
        expect(
          f.requests
            .filter((r) => r.path.startsWith("search/"))
            .map((r) => decodeURIComponent(r.path)),
        ).toEqual(
          expect.arrayContaining([
            expect.stringContaining("assignee:alice"),
            expect.stringContaining("review-requested:alice"),
            expect.stringContaining("mentions:alice"),
          ]),
        );
        expect(f.requests.some((r) => r.path.includes("since=2026-11-05T00%3A00%3A05"))).toBe(true);
        expect(new Set(f.pins)).toEqual(new Set(["github.com"]));
        expect(f.accounts).toEqual(["alice"]);
      }),
  );
  it.effect("revalidates saved validators after restart and records no observations twice", () =>
    Effect.gen(function* () {
      const f = yield* fake(({ path, ifNoneMatch }) => {
        if (path.startsWith("search/"))
          return response({ total_count: 0, incomplete_results: false, items: [] });
        if (ifNoneMatch) return response(null, { etag: '"same"' }, 304);
        if (path === "repos/alice/repo/pulls/7") return response(pr, { etag: '"same"' });
        if (path.includes("/check-runs"))
          return response(
            {
              check_runs: [
                {
                  id: 4,
                  status: "completed",
                  conclusion: "failure",
                  completed_at: "2026-11-05T00:00:13Z",
                },
              ],
            },
            { etag: '"same"' },
          );
        return response([], { etag: '"same"' });
      });
      const first = yield* f.adapter.poll(input());
      expect(first.triggers.map((trigger) => trigger.kind)).toEqual(["check", "ci_finished"]);
      const restarted = yield* makeGitHubSourceAdapter(f.api, yield* makeGitHubAccount(f.api)).poll(
        input({
          known: first.threads,
          position: { ...position, baseline: true, revision: 1, cursor: first.cursor },
        }),
      );
      expect(restarted.triggers).toHaveLength(0);
      expect(f.requests.some((r) => r.ifNoneMatch === '"same"')).toBe(true);
    }),
  );
  it.effect("settles the current head across cached pages and detects new CI attempts", () =>
    Effect.gen(function* () {
      const checkUrl = "https://github.com/alice/repo/actions/runs/1/job/4";
      const checkedAt = "2026-11-05T00:00:13Z";
      const failedCheck = {
        id: 4,
        name: "app tests / renderer-1",
        status: "completed",
        conclusion: "failure" as string | null,
        completed_at: checkedAt,
        html_url: checkUrl,
      };
      const succeededStatus = {
        id: 8,
        context: "deploy",
        state: "success",
        created_at: checkedAt,
      };
      let head = "abcdef0";
      let checks = [failedCheck];
      let extraChecks: typeof checks = [];
      let statuses = [{ ...succeededStatus, id: 7, state: "pending" }];
      let checkValidator = '"checks"';
      let suites: {
        id: number;
        status: string;
        conclusion: string | null;
        latest_check_runs_count: number;
      }[] = [];
      const f = yield* fake(
        ({ path, ifNoneMatch }) => {
          if (path.startsWith("search/"))
            return response({ total_count: 0, incomplete_results: false, items: [] });
          if (path === "repos/alice/repo/pulls/7") return response({ ...pr, head: { sha: head } });
          if (path.includes("/check-runs?page=2")) return response({ check_runs: extraChecks });
          if (path.includes("/check-runs")) {
            if (ifNoneMatch === checkValidator) return response(null, {}, 304);
            return response(
              { check_runs: checks },
              {
                etag: checkValidator,
                link: `<https://api.github.com/repos/alice/repo/commits/${head}/check-runs?page=2>; rel="next"`,
              },
            );
          }
          if (path.includes("/statuses")) return response(statuses);
          return response([]);
        },
        10,
        () => suites,
      );
      const poll = Effect.fnUntraced(function* (previous?: PollResult) {
        const adapter = makeGitHubSourceAdapter(f.api, yield* makeGitHubAccount(f.api));
        return yield* adapter.poll(
          previous
            ? input({
                known: previous.threads,
                position: { ...position, baseline: true, cursor: previous.cursor },
              })
            : input({
                position: {
                  ...position,
                  cursor: {
                    ...position.cursor,
                    validators: {
                      [`etag:repos/alice/repo/commits/${head}/check-runs?per_page=100`]:
                        checkValidator,
                    },
                  },
                },
              }),
        );
      });
      const pending = yield* poll();
      expect(pending.triggers.map((trigger) => trigger.kind)).toEqual(["check", "status"]);
      statuses = [succeededStatus, { ...statuses[0]!, context: "DEPLOY" }];
      // A workflow still running jobs it has not created yet keeps CI unfinished.
      suites = [
        { id: 1, status: "in_progress", conclusion: null, latest_check_runs_count: 1 },
        { id: 2, status: "queued", conclusion: null, latest_check_runs_count: 0 },
      ];
      const running = yield* poll(pending);
      expect(running.triggers.some((trigger) => trigger.kind === "ci_finished")).toBe(false);
      // GitHub can leave a suite without check runs queued forever; it gates nothing.
      suites = [suites[1]!, { ...suites[0]!, status: "completed", conclusion: "failure" }];
      const settled = yield* poll(running);
      const rollup = settled.triggers.find((trigger) => trigger.kind === "ci_finished");
      expect(rollup).toMatchObject({
        actor_class: "ci",
        text: `1 failed — app tests / renderer-1 ${checkUrl}; 1 passed`,
        metadata: { head_sha: head, state: "failure" },
      });
      expect(f.requests.filter((r) => r.ifNoneMatch === checkValidator)).toHaveLength(2);
      expect((yield* poll(settled)).triggers).toEqual([]);

      // A new check on a later page must block settlement even if the first page is unchanged.
      extraChecks = [{ ...failedCheck, id: 5, status: "in_progress", conclusion: null }];
      const added = yield* poll(settled);
      expect(added.triggers.map((trigger) => trigger.kind)).toEqual(["check"]);
      extraChecks = [{ ...extraChecks[0]!, status: "completed", conclusion: "success" }];
      const expanded = yield* poll(added);
      expect(expanded.triggers.filter((trigger) => trigger.kind === "ci_finished")).toEqual([
        expect.objectContaining({
          text: `1 failed — app tests / renderer-1 ${checkUrl}; 2 passed`,
        }),
      ]);

      checkValidator = '"rerunning"';
      checks = [{ ...failedCheck, status: "queued", conclusion: null }];
      const rerunning = yield* poll(expanded);
      expect(rerunning.triggers.map((trigger) => trigger.kind)).toEqual(["check"]);
      checkValidator = '"reran"';
      checks = [failedCheck];
      const reran = yield* poll(rerunning);
      expect(reran.triggers.filter((trigger) => trigger.kind === "ci_finished")).toEqual([
        expect.objectContaining({
          text: `1 failed — app tests / renderer-1 ${checkUrl}; 2 passed`,
        }),
      ]);

      expect(
        reran.triggers.find((trigger) => trigger.kind === "ci_finished")?.semantic_key,
      ).not.toBe(expanded.triggers.find((trigger) => trigger.kind === "ci_finished")?.semantic_key);

      head = "fedcba0";
      checks = [{ ...failedCheck, conclusion: "success" }];
      const nextHead = yield* poll(reran);
      expect(nextHead.triggers.filter((trigger) => trigger.kind === "ci_finished")).toEqual([
        expect.objectContaining({
          text: "3 checks",
          metadata: { head_sha: head, state: "success" },
        }),
      ]);
    }),
  );
  it.effect(
    "preserves repeated CI transitions and deduplicates snapshot lifecycle against timeline",
    () =>
      Effect.gen(function* () {
        let state = "failure";
        let closed = false;
        const f = yield* fake(({ path }) => {
          if (path.startsWith("search/"))
            return response({ total_count: 0, incomplete_results: false, items: [] });
          if (path === "repos/alice/repo/pulls/7")
            return response({ ...pr, state: closed ? "closed" : "open" });
          if (path.includes("/timeline"))
            return response(
              closed
                ? [{ id: 44, event: "closed", actor: user, created_at: "2026-11-05T00:01:00Z" }]
                : [],
            );
          if (path.includes("/check-runs"))
            return response({
              check_runs: [
                {
                  id: 4,
                  status: "completed",
                  conclusion: state,
                  completed_at: "2026-11-05T00:00:13Z",
                },
              ],
            });
          return response([]);
        });
        const first = yield* f.adapter.poll(input());
        state = "success";
        const second = yield* f.adapter.poll(
          input({
            known: first.threads,
            position: { ...position, baseline: true, revision: 1, cursor: first.cursor },
          }),
        );
        state = "failure";
        closed = true;
        const third = yield* f.adapter.poll(
          input({
            nowMs: boundary + 90000,
            known: second.threads,
            position: { ...position, baseline: true, revision: 2, cursor: second.cursor },
          }),
        );
        expect(
          [first, second, third].map(
            (p) => p.triggers.find((t) => t.kind === "check")?.semantic_key,
          ),
        ).toEqual([
          expect.stringContaining(":failure:1"),
          expect.stringContaining(":success:2"),
          expect.stringContaining(":failure:3"),
        ]);
        expect(third.triggers.filter((t) => t.kind === "closed")).toHaveLength(1);
      }),
  );
  it.effect("keeps the actual merge time across catch-up and a revalidated PR", () =>
    Effect.gen(function* () {
      const mergedAt = "2026-11-05T00:01:00Z";
      let revalidate = false;
      const f = yield* fake(({ path, ifNoneMatch }) => {
        if (path.startsWith("search/"))
          return response({ total_count: 0, incomplete_results: false, items: [] });
        if (path === "repos/alice/repo/pulls/7") {
          if (ifNoneMatch === '"merged"') return response(null, {}, 304);
          return response(
            {
              ...pr,
              state: "closed",
              merged_at: mergedAt,
              head: { sha: "abc", ref: "work", repo: { id: 10, full_name: "alice/repo" } },
            },
            { etag: '"merged"' },
          );
        }
        if (path.includes("/check-runs")) return response({ check_runs: [] });
        if (path.includes("issues/7/comments") && revalidate)
          return response([{ ...event(1), updated_at: "2026-11-06T00:01:00Z" }]);
        return response([]);
      });
      const first = yield* f.adapter.poll(input({ nowMs: boundary + 86_400_000 }));
      expect(first.triggers.find((t) => t.kind === "merged")?.occurred_at_ms).toBe(
        Date.parse(mergedAt),
      );
      revalidate = true;
      const next = yield* f.adapter.poll(
        input({
          nowMs: boundary + 86_520_000,
          known: first.threads,
          position: { ...position, baseline: true, revision: 1, cursor: first.cursor },
        }),
      );
      expect(f.requests.some((request) => request.ifNoneMatch === '"merged"')).toBe(true);
      expect(next.triggers.find((t) => t.kind === "comment")?.metadata).toMatchObject({
        thread_root: { closed_at_ms: Date.parse(mergedAt) },
      });
    }),
  );
  it.effect("never accepts another account or an incomplete discovery window", () =>
    Effect.gen(function* () {
      const f = yield* fake(() =>
        response({ total_count: 0, incomplete_results: true, items: [] }),
      );
      expect(yield* f.adapter.poll(input()).pipe(Effect.flip)).toMatchObject({
        reason: "discovery_incomplete",
      });
      expect(
        yield* f.adapter
          .poll(input({ source: { ...source, config: { ...source.config, account_id: "2" } } }))
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "account_changed" });
    }),
  );
  it.effect(
    "shares transition identities across overlapping Sources with different poll histories",
    () =>
      Effect.gen(function* () {
        let state = "failure";
        const f = yield* fake(({ path }) => {
          if (path.startsWith("search/"))
            return response({ total_count: 0, incomplete_results: false, items: [] });
          if (path === "repos/alice/repo/pulls/7") return response(pr);
          if (path.includes("/check-runs"))
            return response({
              check_runs: [
                {
                  id: 4,
                  status: "completed",
                  conclusion: state,
                  completed_at: "2026-11-05T00:00:13Z",
                },
              ],
            });
          if (path.includes("/timeline"))
            return response([{ event: "committed", sha: "commit-with-no-numeric-id" }]);
          return response([]);
        });
        const first = yield* f.adapter.poll(input());
        const overlap = yield* f.adapter.poll(
          input({ source: { ...source, id: "overlap" }, known: first.threads }),
        );
        expect(overlap.triggers).toHaveLength(0);
        expect(overlap.quarantine).toHaveLength(0);
        state = "success";
        const second = yield* f.adapter.poll(
          input({
            known: first.threads,
            position: { ...position, baseline: true, cursor: first.cursor },
          }),
        );
        state = "failure";
        const fromOriginal = yield* f.adapter.poll(
          input({
            known: second.threads,
            position: { ...position, baseline: true, cursor: second.cursor },
          }),
        );
        const fromOverlap = yield* f.adapter.poll(
          input({
            source: { ...source, id: "overlap" },
            known: second.threads,
            position: { ...position, baseline: true, cursor: overlap.cursor },
          }),
        );
        expect(fromOverlap.triggers.find((t) => t.kind === "check")?.semantic_key).toBe(
          fromOriginal.triggers.find((t) => t.kind === "check")?.semantic_key,
        );
        expect(fromOverlap.triggers.find((t) => t.kind === "check")?.semantic_key).toContain(
          ":failure:3",
        );
      }),
  );
  it.effect("baselines a newly watched repository independently of an older Source", () =>
    Effect.gen(function* () {
      const f = yield* fake(({ path }) => {
        if (path.startsWith("search/"))
          return response({ total_count: 1, incomplete_results: false, items: [pr] });
        if (path === "repos/alice/repo/pulls/7") return response(pr);
        if (path.includes("/issues/7/comments")) return response([event(1)]);
        if (path.includes("/check-runs"))
          return response({
            check_runs: [
              {
                id: 10,
                status: "completed",
                conclusion: "success",
                completed_at: "2026-11-05T00:00:13Z",
              },
            ],
          });
        return response([]);
      });
      const result = yield* f.adapter.poll(
        input({
          position: {
            ...position,
            cursor: {
              ...position.cursor,
              baseline_at_ms: boundary + 15000,
              watermark_ms: boundary + 15000,
            },
          },
        }),
      );
      expect(result.triggers).toHaveLength(0);
      expect(result.cursor.baseline_at_ms).toBe(boundary + 15000);
    }),
  );
  it.effect("keeps a read's batch and cursor bounded by what changed, not by history", () =>
    Effect.gen(function* () {
      const numbers = Array.from({ length: 40 }, (_, index) => index + 100);
      const body = "b".repeat(60_000);
      const f = yield* fake(({ path, ifNoneMatch }) => {
        if (path.startsWith("search/"))
          return response({ total_count: 0, incomplete_results: false, items: [] });
        if (ifNoneMatch) return response(null, { etag: ifNoneMatch }, 304);
        const number = /^repos\/alice\/repo\/pulls\/(\d+)$/.exec(path)?.[1];
        if (number)
          return response(
            {
              ...pr,
              id: 1000 + Number(number),
              number: Number(number),
              body,
              html_url: `https://github.com/alice/repo/pull/${number}`,
              head: {
                sha: "abc",
                ref: `work-${number}`,
                repo: { id: 10, full_name: "alice/repo" },
              },
            },
            { etag: `"pr-${number}"` },
          );
        if (path.includes("/check-runs")) return response({ check_runs: [] }, { etag: '"runs"' });
        return response([], { etag: '"empty"' });
      });
      const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
      const first = yield* f.adapter.poll(input({ pullRequestNumbers: numbers }));
      expect(first.threads).toHaveLength(40);
      // Whole pull request bodies never enter the cursor.
      expect(size(first.cursor)).toBeLessThan(numbers.length * 2500);
      const second = yield* f.adapter.poll(
        input({
          pullRequestNumbers: numbers,
          known: first.threads,
          position: { ...position, baseline: true, revision: 1, cursor: first.cursor },
        }),
      );
      // Unchanged threads stay out of the batch however many Core keeps.
      expect(second.threads).toEqual([]);
      expect(second.triggers).toEqual([]);
      expect(size(second.cursor)).toBeLessThanOrEqual(size(first.cursor));
    }),
  );
  it.effect(
    "isolates a thread GitHub cannot read and catches up its comments once it returns",
    () =>
      Effect.gen(function* () {
        let gone = true;
        const issue = (number: number) => ({
          ...pr,
          id: 500 + number,
          number,
          pull_request: undefined,
          html_url: `https://github.com/alice/repo/issues/${number}`,
        });
        const stored = (number: number): ExternalThread => ({
          id: `github:github.com:10:${number}`,
          host: "github.com",
          repository_id: "10",
          repository: "alice/repo",
          number,
          kind: "issue",
          url: `https://github.com/alice/repo/issues/${number}`,
          title: "Work",
          state: "open",
          head: null,
          draft: false,
          observation_revision: 3,
          observations: {},
        });
        const f = yield* fake(({ path, operation }) => {
          if (path.startsWith("search/"))
            return response({ total_count: 0, incomplete_results: false, items: [] });
          if (path === "repos/alice/repo/issues/8")
            return gone
              ? new GitHubApiNotFoundError({ host: "github.com", operation })
              : response(issue(8));
          if (path === "repos/alice/repo/issues/9") return response(issue(9));
          if (path.includes("issues/8/comments")) return response([event(1)]);
          return response([]);
        });
        const failing = yield* f.adapter.poll(
          input({
            known: [stored(8), stored(9)],
            pullRequestNumbers: [],
            position: {
              ...position,
              baseline: true,
              cursor: { ...position.cursor, watermark_ms: boundary + 10000 },
            },
          }),
        );
        expect(failing.threadFailures).toEqual([
          { number: 8, reason: "not_found", evidence: { status: 404 } },
        ]);
        expect(failing.threads.map((thread) => thread.number)).toEqual([9]);
        expect(failing.cursor.watermark_ms).toBe(boundary + 20000);
        gone = false;
        const recovered = yield* f.adapter.poll(
          input({
            known: [stored(8), { ...stored(9), ...failing.threads[0]! }],
            pullRequestNumbers: [],
            nowMs: boundary + 90000,
            position: { ...position, baseline: true, revision: 1, cursor: failing.cursor },
          }),
        );
        // The thread's comments resume from the window it missed, not the repository's.
        expect(
          f.requests.some(
            (r) =>
              r.path.includes("issues/8/comments") &&
              r.path.includes("since=2026-11-05T00%3A00%3A05"),
          ),
        ).toBe(true);
        expect(recovered.threadFailures).toEqual([]);
        expect(
          recovered.triggers.filter((t) => t.kind === "comment").map((t) => t.thread_id),
        ).toEqual(["github:github.com:10:8"]);
      }),
  );
  it("honors poll and retry floors and rejects credential redirection", () => {
    expect(overlapStart(10000, 8000)).toBe(8000);
    expect(responseDelay({ "x-poll-interval": "120", "retry-after": "180" }, boundary)).toBe(
      180000,
    );
    expect(responseDelay({ "retry-after": "Thu, 05 Nov 2026 00:04:00 GMT" }, boundary)).toBe(
      240000,
    );
    expect(() =>
      nextPage('<https://evil.example/api/v3/repos?page=2>; rel="next"', "github.com"),
    ).toThrow("Invalid GitHub pagination target");
  });
});
it.effect(
  "verifies a context URL with pinned account and immutable repository identity before following",
  () =>
    Effect.gen(function* () {
      const f = yield* fake(({ path }) =>
        path === "repos/alice/repo"
          ? response({ id: 10, full_name: "alice/repo" })
          : response({
              ...pr,
              head: { sha: "abc", ref: "nodex-1-work", repo: { id: 10, full_name: "alice/repo" } },
            }),
      );
      const verified = yield* f.adapter.verifyThread(source, pr.html_url);
      expect(verified.id).toBe("github:github.com:10:7");
      expect(verified.head).toEqual({
        repository_id: "10",
        repository: "alice/repo",
        branch: "nodex-1-work",
        sha: "abc",
      });
      expect(f.pins.every((pin) => pin === "github.com")).toBe(true);
      const before = f.requests.length;
      for (const url of [
        "https://evil.example/alice/repo/pull/7",
        "https://alice:password@github.com/alice/repo/pull/7",
        "https://github.com/alice/repo/pull/7?redirect=elsewhere",
        "https://github.com/unwatched/repo/pull/7",
      ]) {
        const result = yield* f.adapter.verifyThread(source, url).pipe(Effect.result);
        expect(result._tag).toBe("Failure");
      }
      expect(f.requests.length).toBe(before);
      const changed = yield* fake(undefined, 20);
      expect(
        (yield* changed.adapter.verifyThread(source, pr.html_url).pipe(Effect.result))._tag,
      ).toBe("Failure");
      expect(changed.requests.some((r) => r.path.includes("pulls/7"))).toBe(false);
    }),
);
it.effect(
  "discovers a Workspace PR by exact branch and keeps only the reviewer's effective decision",
  () =>
    Effect.gen(function* () {
      const head = { sha: "abc", ref: "nodex-1-work", repo: { id: 10, full_name: "alice/repo" } };
      const f = yield* fake(({ path }) => {
        if (path.startsWith("search/"))
          return response({ total_count: 0, incomplete_results: false, items: [] });
        if (path.startsWith("repos/alice/repo/pulls?"))
          return response([
            { ...pr, head },
            { ...pr, number: 8, head: { ...head, repo: { id: 20, full_name: "fork/repo" } } },
          ]);
        if (path === "repos/alice/repo/pulls/7") return response({ ...pr, head });
        if (path.includes("/reviews?"))
          return response([
            { id: 1, user, state: "CHANGES_REQUESTED", submitted_at: "2026-11-05T00:00:10Z" },
            { id: 2, user, state: "APPROVED", submitted_at: "2026-11-05T00:00:11Z" },
          ]);
        if (path.includes("check-runs")) return response({ check_runs: [] });
        return response([]);
      });
      const result = yield* f.adapter.poll(
        input({ pullRequestNumbers: [], workspaceBranches: ["nodex-1-work"] }),
      );
      expect(result.threads.map((t) => t.number)).toEqual([7]);
      expect(result.triggers.filter((t) => t.kind === "review").map((t) => t.metadata)).toEqual([
        expect.objectContaining({ state: "CHANGES_REQUESTED", effective: false }),
        expect.objectContaining({ state: "APPROVED", effective: true }),
      ]);
    }),
);
it.effect("refuses a replacement repository before reading or delivering its threads", () =>
  Effect.gen(function* () {
    const f = yield* fake(undefined, 20);
    expect((yield* f.adapter.poll(input()).pipe(Effect.result))._tag).toBe("Failure");
    expect(f.requests.map((r) => r.path)).toEqual(["user", "repos/alice/repo"]);
  }),
);

it.effect(
  "event Automations discover unaddressed new threads and retain label and root evidence",
  () =>
    Effect.gen(function* () {
      const issue = {
        ...pr,
        number: 8,
        pull_request: undefined,
        html_url: "https://github.com/alice/repo/issues/8",
        created_at: "2026-11-05T00:00:05Z",
        body: "Please fix this concrete failure",
        labels: [{ name: "bug" }],
      };
      const f = yield* fake(({ path }) => {
        if (path.startsWith("search/"))
          return response({ total_count: 1, incomplete_results: false, items: [issue] });
        if (path === "repos/alice/repo/issues/8") return response(issue);
        if (path.includes("issues/8/timeline"))
          return response([
            {
              id: 45,
              event: "labeled",
              label: { name: "bug" },
              actor: user,
              created_at: "2026-11-05T00:00:10Z",
            },
          ]);
        return response([]);
      });
      const result = yield* f.adapter.poll(
        input({
          watchRepositoryEvents: true,
          pullRequestNumbers: [],
          source: {
            ...source,
            config: {
              ...source.config,
              discovery: { assigned: false, mentions: false, review_requests: false },
            },
          },
        }),
      );
      expect(result.triggers.find((t) => t.kind === "opened")).toMatchObject({
        actor_class: "person",
        text: "Please fix this concrete failure",
        metadata: { labels: ["bug"] },
      });
      expect(result.triggers.find((t) => t.kind === "labeled")).toMatchObject({
        metadata: {
          label: "bug",
          labels: ["bug"],
          thread_root: { text: "Please fix this concrete failure", actor_login: "alice" },
        },
      });
      expect(result.triggers.some((t) => t.kind.startsWith("discovery_"))).toBe(false);
    }),
);
