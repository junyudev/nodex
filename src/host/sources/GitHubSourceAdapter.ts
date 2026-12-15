import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { z } from "zod";
import {
  GitHubApi,
  type GitHubApiError,
  type GitHubRestResponse,
} from "@nodex/agent-runtime/github-source";
import type { components } from "@nodex/core-protocol";
import { GitHubAccount } from "../github/GitHubAccount";
const jsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
type Model = components["schemas"];
export type Source = Model["Source"];
export type Repository = Model["SourceRepository"];
export type Position = Model["SourcePosition"];
export type ExternalThread = Model["ExternalThread"];
export type Trigger = Model["SourceTriggerInput"];
export type Cursor = Model["SourceCursor"];
export class SourceReadError extends Schema.TaggedError<SourceReadError>()("SourceReadError", {
  reason: Schema.String,
  retryAtMs: Schema.optional(Schema.Finite),
  status: Schema.optional(Schema.Int),
}) {}
/** These stop the whole repository read. Any other failure belongs to the one thread it reached. */
const repositoryWideReasons = new Set([
  "credential",
  "account_changed",
  "rate_limited",
  "github_unreachable",
]);
function readFailure(error: GitHubApiError): SourceReadError {
  switch (error._tag) {
    case "GitHubApiAuthenticationError":
    case "GitHubCliMissingError":
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "GitHubCliFailedError":
      return new SourceReadError({ reason: "credential" });
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return new SourceReadError({
        reason: "rate_limited",
        ...(typeof error.retryAt === "number" ? { retryAtMs: error.retryAt } : {}),
      });
    case "GitHubApiNotFoundError":
      return new SourceReadError({ reason: "not_found", status: 404 });
    case "GitHubApiResponseError":
      return new SourceReadError({ reason: "github_read", status: error.status });
    case "GitHubApiRequestError":
      // One slow answer, such as a very long timeline, belongs to its thread.
      return new SourceReadError({
        reason: Cause.isTimeoutError(error.cause) ? "timeout" : "github_unreachable",
      });
  }
}
/** Root evidence on each Trigger is an excerpt; the thread's own Triggers keep its full text. */
const ROOT_EXCERPT_CHARS = 1000;
const CI_SNAPSHOT_BUDGET_BYTES = 128 * 1024;
const rootSchema = z.object({
  text: z.string(),
  actor_login: z.string(),
  labels: z.array(z.string()),
  closed_at_ms: z.number().int().optional(),
});
type Root = z.infer<typeof rootSchema>;
/**
 * What one thread's last complete read keeps for the next: validators and compact CI pages, never
 * whole bodies. `since` is the comment window a thread still owes after a read that skipped it.
 */
const threadMemoSchema = z.object({
  etag: z.record(z.string(), z.string()),
  next: z.record(z.string(), z.string()),
  body: z.record(z.string(), z.string()),
  root: rootSchema.optional(),
  since: z.number().int().optional(),
});
type ThreadMemo = z.infer<typeof threadMemoSchema>;
type Validators = Pick<ThreadMemo, "etag" | "next" | "body">;
interface PageMemo {
  readonly old: Validators;
  readonly next: Validators;
  /** Keeps a compact copy of each page, parsed with this schema, to revalidate CI pages. */
  readonly ci?: z.ZodType | undefined;
  /** A thread revalidates only when Core's copy can stand in for an unchanged answer. */
  readonly revalidate?: boolean;
}
const validators = (): ThreadMemo => ({ etag: {}, next: {}, body: {} });
function threadMemo(saved: Readonly<Record<string, string>>, number: number): ThreadMemo {
  const value = saved[`thread:${number}`];
  if (value === undefined) return validators();
  try {
    const parsed = threadMemoSchema.safeParse(parseJson(value));
    return parsed.success ? parsed.data : validators();
  } catch {
    return validators();
  }
}
function repositoryValidators(saved: Readonly<Record<string, string>>): Validators {
  const memo = validators();
  for (const [key, value] of Object.entries(saved)) {
    if (key.startsWith("etag:")) memo.etag[key.slice(5)] = value;
    else if (key.startsWith("next:")) memo.next[key.slice(5)] = value;
  }
  return memo;
}
/** CI observations of an earlier head are never consulted again; keep the thread's copy small. */
function forgetEarlierHeads(
  observations: Record<string, Model["SourceObservation"]>,
  head: string,
): void {
  for (const key of Object.keys(observations)) {
    const observed =
      /^(?:check|status):[^:]+:(.+)$/.exec(key)?.[1] ?? /^ci_finished:(.+)$/.exec(key)?.[1];
    if (observed !== undefined && observed !== head) delete observations[key];
  }
}
/** Whether a read changed anything Core keeps for this thread. */
function sameObservation(stored: ExternalThread, read: ExternalThread): boolean {
  const canonical = (thread: ExternalThread) =>
    jsonString([
      thread.kind,
      thread.url,
      thread.repository,
      thread.title,
      thread.state,
      thread.draft ?? false,
      thread.head
        ? [thread.head.repository_id, thread.head.repository, thread.head.branch, thread.head.sha]
        : null,
      Object.entries(thread.observations)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, value]) => [key, value.fingerprint, value.revision]),
    ]);
  return canonical(stored) === canonical(read);
}
const timestampSchema = z.string().refine((value) => Number.isFinite(Date.parse(value)));
const bodySchema = z.string().refine((value) => new TextEncoder().encode(value).length <= 65536);
const userSchema = z.object({
  login: z.string(),
  id: z.number().int().positive(),
  type: z.string().optional(),
});
const threadSchema = z.object({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  title: z.string().max(2000),
  state: z.string(),
  html_url: z.string(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  body: bodySchema.nullish(),
  user: userSchema,
  pull_request: z.unknown().optional(),
  labels: z.array(z.object({ name: z.string() })).optional(),
  draft: z.boolean().optional(),
  merged_at: timestampSchema.nullish(),
  closed_at: timestampSchema.nullish(),
  head: z
    .object({
      sha: z.string().regex(/^[a-f0-9]{1,64}$/i),
      ref: z.string().optional(),
      repo: z.object({ id: z.number().int().positive(), full_name: z.string() }).nullish(),
    })
    .optional(),
});
const eventSchema = z.object({
  id: z.number().int().positive(),
  body: bodySchema.nullish(),
  user: userSchema.nullish(),
  actor: userSchema.nullish(),
  event: z.string().optional(),
  state: z.string().optional(),
  status: z.string().optional(),
  conclusion: z.string().nullish(),
  created_at: timestampSchema.nullish(),
  updated_at: timestampSchema.nullish(),
  submitted_at: timestampSchema.nullish(),
  completed_at: timestampSchema.nullish(),
  started_at: timestampSchema.nullish(),
  html_url: z.string().optional(),
  details_url: z.string().nullish(),
  target_url: z.string().nullish(),
  context: z.string().optional(),
  name: z.string().optional(),
  label: z.object({ name: z.string() }).optional(),
});
type GitHubEvent = z.infer<typeof eventSchema>;
const suiteSchema = z.object({
  id: z.number().int().positive(),
  status: z.string(),
  conclusion: z.string().nullish(),
  latest_check_runs_count: z.number().int().nonnegative(),
});
type CiObservation = {
  version: string;
  outcome: "passed" | "failed" | "skipped" | null;
  time: number;
  name: string;
  url: string;
};

function ciOutcome(kind: string, event: GitHubEvent): CiObservation["outcome"] {
  if (kind === "status") {
    if (event.state === "success") return "passed";
    return event.state === "failure" || event.state === "error" ? "failed" : null;
  }
  if (event.status !== "completed" || !event.conclusion) return null;
  if (event.conclusion === "success") return "passed";
  return event.conclusion === "skipped" || event.conclusion === "neutral" ? "skipped" : "failed";
}

function ciSummary(checks: readonly CiObservation[]) {
  const passed = checks.filter((check) => check.outcome === "passed").length;
  const failed = checks.filter((check) => check.outcome === "failed");
  const skipped = checks.length - passed - failed.length;
  if (passed === checks.length)
    return { state: "success", text: `${passed} ${passed === 1 ? "check" : "checks"}` };

  const summary: string[] = [];
  if (failed.length) {
    const details = failed.slice(0, 3).map(({ name, url }) => {
      const label = Array.from(name.replace(/\s+/g, " ").trim()).slice(0, 80).join("");
      return url && url.length <= 200 ? `${label} ${url}` : label;
    });
    if (failed.length > details.length) details.push(`+${failed.length - details.length} more`);
    summary.push(`${failed.length} failed — ${details.join(", ")}`);
  }
  if (passed) summary.push(`${passed} passed`);
  if (skipped) summary.push(`${skipped} skipped or neutral`);
  return { state: failed.length ? "failure" : "completed", text: summary.join("; ") };
}

const lifecycle = new Set([
  "labeled",
  "unlabeled",
  "ready_for_review",
  "convert_to_draft",
  "closed",
  "merged",
  "reopened",
]);
const digest = (value: string) => bytesToHex(sha256(new TextEncoder().encode(value)));
const timestamp = (value: string | undefined | null) => (value ? Date.parse(value) : NaN);
export const overlapStart = (watermark: number, boundary: number) =>
  Math.max(boundary, watermark - 5000);
export function responseDelay(headers: GitHubRestResponse["headers"], now: number): number {
  const poll = Number(headers["x-poll-interval"]);
  const retry = headers["retry-after"];
  const retryMs =
    retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - now : 0;
  return Math.max(
    60000,
    Number.isFinite(poll) ? poll * 1000 : 0,
    Number.isFinite(retryMs) ? retryMs : 0,
  );
}
export interface PollResult {
  /** Threads that are new or changed since Core's copy; unchanged threads stay out of the batch. */
  threads: ExternalThread[];
  triggers: Trigger[];
  cursor: Cursor;
  delayMs: number;
  quarantine: unknown[];
  /** Threads this read could not observe; the rest of the repository still commits. */
  threadFailures: Model["SourceThreadFailure"][];
}
export interface PollInput {
  source: Source;
  repository: Repository;
  position: Position;
  /** Threads Core still polls: open, or followed by unfinished work. */
  known: readonly ExternalThread[];
  /** Core's copy of other threads this read reaches, such as a retired thread discovery found. */
  stored: (numbers: readonly number[]) => Effect.Effect<readonly ExternalThread[], SourceReadError>;
  pullRequestNumbers: readonly number[];
  workspaceBranches?: readonly string[];
  watchRepositoryEvents?: boolean;
  nowMs: number;
}
export interface GitHubSourceReader {
  verify(
    host: string,
    account?: string,
  ): Effect.Effect<{ login: string; id: string }, SourceReadError>;
  repository(
    host: string,
    name: string,
    account: string,
  ): Effect.Effect<Repository, SourceReadError>;
  verifyThread(source: Source, url: string): Effect.Effect<ExternalThread, SourceReadError>;
  poll(input: PollInput): Effect.Effect<PollResult, SourceReadError>;
}
export class GitHubSourceAdapter extends Context.Service<GitHubSourceAdapter, GitHubSourceReader>()(
  "nodex/GitHubSourceAdapter",
) {}
export const makeGitHubSourceAdapter = (
  api: GitHubApi["Service"],
  accounts: GitHubAccount["Service"],
): GitHubSourceReader => {
  const verified = (host: string, account?: string, id?: string) =>
    accounts.verify(host, account, id).pipe(
      Effect.mapError(
        (error) =>
          new SourceReadError({
            reason: error._tag === "GitHubAccountVerificationError" ? error.reason : "credential",
          }),
      ),
    );
  const authenticated = Effect.fn("GitHubSourceAdapter.authenticated")(function* <A, E, R>(
    host: string,
    account: string | undefined,
    id: string | undefined,
    use: () => Effect.Effect<A, E, R>,
  ) {
    const credential = yield* verified(host, account, id);
    return yield* credential.use(use());
  });
  const verify = (host: string, account?: string) =>
    verified(host, account).pipe(Effect.map(({ login, id }) => ({ login, id })));
  const readRepository = Effect.fn("GitHubSourceAdapter.readRepository")(function* (
    host: string,
    name: string,
  ) {
    const response = yield* api
      .rest({ host, path: `repos/${name}`, operation: "source.repository" })
      .pipe(Effect.mapError(() => new SourceReadError({ reason: "repository" })));
    if (response.truncated || response.invalidUtf8)
      return yield* new SourceReadError({ reason: "repository" });
    return yield* Effect.try({
      try: () =>
        z
          .object({ id: z.number().int().positive(), full_name: z.string() })
          .parse(parseJson(response.body)),
      catch: () => new SourceReadError({ reason: "repository" }),
    });
  });
  const repository = (host: string, name: string, account: string) =>
    authenticated(host, account, undefined, () =>
      readRepository(host, name).pipe(
        Effect.map((value) => ({ id: String(value.id), name: value.full_name, enabled: true })),
      ),
    );
  const verifyThread = Effect.fn("GitHubSourceAdapter.verifyThread")(function* (
    source: Source,
    value: string,
  ) {
    const url = yield* Effect.try({
      try: () => new URL(value),
      catch: () => new SourceReadError({ reason: "thread_url" }),
    });
    const match = /^\/([^/]+\/[^/]+)\/(issues|pull)\/([1-9][0-9]*)\/?$/.exec(url.pathname);
    const repo = source.config.repositories.find(
      (r) => r.enabled && r.name.toLowerCase() === match?.[1]?.toLowerCase(),
    );
    if (
      !source.enabled ||
      url.protocol !== "https:" ||
      url.hostname !== source.config.host ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      !repo ||
      !match
    )
      return yield* new SourceReadError({ reason: "thread_url" });
    const number = Number(match[3]);
    const kind = match[2] === "pull" ? "pull_request" : "issue";
    return yield* authenticated(
      source.config.host,
      source.config.account_login,
      source.config.account_id,
      () =>
        Effect.gen(function* () {
          const repository = yield* readRepository(source.config.host, repo.name);
          if (
            String(repository.id) !== repo.id ||
            repository.full_name.toLowerCase() !== repo.name.toLowerCase()
          )
            return yield* new SourceReadError({ reason: "repository_changed" });
          const response = yield* api
            .rest({
              host: source.config.host,
              path: `repos/${repo.name}/${kind === "pull_request" ? "pulls" : "issues"}/${number}`,
              operation: "source.thread.verify",
            })
            .pipe(Effect.mapError(() => new SourceReadError({ reason: "thread_unavailable" })));
          const raw = yield* Effect.try({
            try: () => threadSchema.parse(parseJson(response.body)),
            catch: () => new SourceReadError({ reason: "thread_unavailable" }),
          });
          const canonical = `https://${source.config.host}/${repo.name}/${kind === "pull_request" ? "pull" : "issues"}/${number}`;
          if (
            raw.number !== number ||
            raw.html_url.toLowerCase() !== canonical.toLowerCase() ||
            (kind === "issue" && raw.pull_request)
          )
            return yield* new SourceReadError({ reason: "thread_identity" });
          return {
            id: `github:${source.config.host}:${repo.id}:${number}`,
            host: source.config.host,
            repository_id: repo.id,
            repository: repo.name,
            number,
            kind,
            url: canonical,
            title: raw.title,
            state: raw.merged_at ? "merged" : raw.state,
            draft: raw.draft ?? false,
            head:
              raw.head?.repo && raw.head.ref
                ? {
                    repository_id: String(raw.head.repo.id),
                    repository: raw.head.repo.full_name,
                    branch: raw.head.ref,
                    sha: raw.head.sha,
                  }
                : null,
            observation_revision: 0,
            observations: {},
          } satisfies ExternalThread;
        }),
    );
  });
  const poll = Effect.fn("GitHubSourceAdapter.poll")(function* (input: PollInput) {
    const { source, repository, position, nowMs } = input;
    let delayMs = 60000;
    return yield* authenticated(
      source.config.host,
      source.config.account_login,
      source.config.account_id,
      () =>
        Effect.gen(function* () {
          const remote = yield* readRepository(source.config.host, repository.name);
          if (
            String(remote.id) !== repository.id ||
            remote.full_name.toLowerCase() !== repository.name.toLowerCase()
          )
            return yield* new SourceReadError({ reason: "repository_changed" });
          const old = position.cursor;
          const repositoryMemo = { old: repositoryValidators(old.validators), next: validators() };
          const threadMemos = new Map<number, ThreadMemo>();
          // Bound the extra durable cursor data. Pages beyond this budget are read in full.
          let ciSnapshotBudget = CI_SNAPSHOT_BUDGET_BYTES;
          const saved = new Map(input.known.map((thread) => [thread.number, thread]));
          const discovered = new Map<number, ExternalThread>();
          const triggers: Trigger[] = [];
          const quarantine: unknown[] = [];
          const threadFailures: Model["SourceThreadFailure"][] = [];
          const read = new Map<number, ExternalThread>();
          const prefix = `github:${source.config.host}:${repository.id}:`;
          const boundary = old.baseline_at_ms;
          const since = overlapStart(old.watermark_ms, boundary);
          const quarantineItem = (into: unknown[], path: string, item: unknown) => {
            const raw = jsonString(item);
            into.push({ path, hash: digest(raw), item: raw.slice(0, 8000) });
          };
          const request = Effect.fn("GitHubSourceAdapter.request")(function* (
            path: string,
            memo?: PageMemo,
          ) {
            const savedBody = memo?.ci ? memo.old.body[path] : undefined;
            // A CI page revalidates only with its compact copy; a thread only when Core's copy and
            // the kept root can stand in for an unchanged answer.
            const etag =
              memo && (memo.ci ? savedBody !== undefined : memo.revalidate !== false)
                ? memo.old.etag[path]
                : undefined;
            const response = yield* api
              .rest({
                host: source.config.host,
                path,
                operation: "source.poll",
                ...(etag ? { ifNoneMatch: etag } : {}),
              })
              .pipe(Effect.mapError(readFailure));
            delayMs = Math.max(delayMs, responseDelay(response.headers, nowMs));
            if (response.truncated || response.invalidUtf8)
              return yield* new SourceReadError({ reason: "response_incomplete" });
            const unchanged = response.status === 304;
            const next = yield* Effect.try({
              try: () =>
                unchanged
                  ? memo?.old.next[path]
                  : nextPage(response.headers.link, source.config.host),
              catch: () => new SourceReadError({ reason: "invalid_pagination" }),
            });
            if (memo) {
              const validator = response.headers.etag ?? (unchanged ? etag : undefined);
              if (validator) memo.next.etag[path] = validator;
              if (next) memo.next.next[path] = next;
            }
            if (unchanged && !memo?.ci) return { body: null, next };
            const body = unchanged ? savedBody : response.body;
            if (body === undefined)
              return yield* new SourceReadError({ reason: "conditional_snapshot_missing" });
            return yield* Effect.try({
              try: () => ({ body: parseJson(body) as unknown, next }),
              catch: () => new SourceReadError({ reason: "malformed_response" }),
            });
          });
          const list = Effect.fn("GitHubSourceAdapter.pages")(function* (
            start: string,
            memo?: PageMemo,
            field?: string,
          ) {
            const values: unknown[] = [];
            let path: string | undefined = start;
            const visited = new Set<string>();
            while (path) {
              const page = path;
              if (visited.has(page))
                return yield* new SourceReadError({ reason: "pagination_cycle" });
              visited.add(page);
              const response: { body: unknown; next: string | undefined } = yield* request(
                page,
                memo,
              );
              path = response.next;
              if (response.body === null) continue;
              const parsed = z
                .array(z.unknown())
                .safeParse(
                  field && response.body && typeof response.body === "object"
                    ? Reflect.get(response.body, field)
                    : response.body,
                );
              if (!parsed.success)
                return yield* new SourceReadError({ reason: "malformed_collection" });
              values.push(...parsed.data);
              const compact = memo?.ci;
              if (!compact || !memo.next.etag[page]) continue;
              // Keep only the fields observation reads, within a budget for the whole read.
              const items = parsed.data.map((item) => {
                const value = compact.safeParse(item);
                return value.success ? value.data : item;
              });
              const body = jsonString(field ? { [field]: items } : items);
              const size = new TextEncoder().encode(body).length;
              if (size > ciSnapshotBudget) continue;
              memo.next.body[page] = body;
              ciSnapshotBudget -= size;
            }
            return values;
          });
          const emit = (
            into: Trigger[],
            thread: Pick<ExternalThread, "id">,
            event: Omit<Trigger, "thread_id">,
          ) => {
            if (event.occurred_at_ms >= boundary) into.push({ ...event, thread_id: thread.id });
          };
          const snapshot = (
            raw: z.infer<typeof threadSchema>,
            kind: ExternalThread["kind"],
          ): ExternalThread => ({
            id: `${prefix}${raw.number}`,
            host: source.config.host,
            repository_id: repository.id,
            repository: repository.name,
            number: raw.number,
            kind,
            url: `https://${source.config.host}/${repository.name}/${kind === "issue" ? "issues" : "pull"}/${raw.number}`,
            title: raw.title,
            state: raw.merged_at ? "merged" : raw.state,
            draft: raw.draft ?? false,
            head:
              raw.head?.repo && raw.head.ref
                ? {
                    repository_id: String(raw.head.repo.id),
                    repository: raw.head.repo.full_name,
                    branch: raw.head.ref,
                    sha: raw.head.sha,
                  }
                : null,
            observation_revision: 0,
            observations: {},
          });
          const numbers = new Map<number, ExternalThread["kind"]>(
            input.known.map((t) => [t.number, t.kind]),
          );
          for (const number of input.pullRequestNumbers) numbers.set(number, "pull_request");
          // Core links an own PR when it sees the head of a live Workspace branch.
          const workspaceHeads = new Set<number>();
          for (const branch of input.workspaceBranches ?? []) {
            const candidates = yield* list(
              `repos/${repository.name}/pulls?state=all&head=${encodeURIComponent(`${repository.name.split("/")[0]}:${branch}`)}&per_page=100`,
              repositoryMemo,
            );
            for (const item of candidates) {
              const raw = threadSchema.safeParse(item);
              if (!raw.success) {
                quarantineItem(quarantine, "workspace_pull_requests", item);
                continue;
              }
              if (
                raw.data.head?.repo &&
                String(raw.data.head.repo.id) === repository.id &&
                raw.data.head.ref === branch
              ) {
                numbers.set(raw.data.number, "pull_request");
                workspaceHeads.add(raw.data.number);
              }
            }
          }
          const discoveries: [string, boolean, string][] = [
            [
              "assigned",
              source.config.discovery.assigned,
              `assignee:${source.config.account_login}`,
            ],
            [
              "review_requests",
              source.config.discovery.review_requests,
              `is:pr review-requested:${source.config.account_login}`,
            ],
            [
              "mentions",
              source.config.discovery.mentions,
              `mentions:${source.config.account_login}`,
            ],
          ];
          // Search windows end now, so their answers are never revalidated or kept.
          const search = Effect.fn("GitHubSourceAdapter.search")(function* (
            qualifier: string,
            from: number,
            to: number,
          ): Effect.fn.Return<unknown[], SourceReadError> {
            const q = `repo:${repository.name} ${qualifier} updated:${DateTime.formatIso(DateTime.makeUnsafe(from))}..${DateTime.formatIso(DateTime.makeUnsafe(to))}`;
            const path = `search/issues?q=${encodeURIComponent(q)}&sort=updated&order=asc&per_page=100`;
            const first = yield* request(path);
            const parsed = z
              .object({
                total_count: z.number(),
                incomplete_results: z.boolean(),
                items: z.array(z.unknown()),
              })
              .safeParse(first.body);
            if (!parsed.success || parsed.data.incomplete_results)
              return yield* new SourceReadError({ reason: "discovery_incomplete" });
            if (parsed.data.total_count >= 1000) {
              if (to - from < 2000)
                return yield* new SourceReadError({ reason: "discovery_window_overflow" });
              const middle = Math.floor((from + to) / 2000) * 1000;
              return [
                ...(yield* search(qualifier, from, middle)),
                ...(yield* search(qualifier, middle, to)),
              ];
            }
            const values = [...parsed.data.items];
            let next = first.next;
            while (next) {
              const page = yield* request(next);
              const items = z
                .object({ items: z.array(z.unknown()), incomplete_results: z.boolean() })
                .safeParse(page.body);
              if (!items.success || items.data.incomplete_results)
                return yield* new SourceReadError({ reason: "discovery_incomplete" });
              values.push(...items.data.items);
              next = page.next;
            }
            return values;
          });
          if (input.watchRepositoryEvents) {
            for (const item of yield* search("", since, nowMs)) {
              const parsed = threadSchema.safeParse(item);
              if (!parsed.success) {
                quarantineItem(quarantine, "event_automation_threads", item);
                continue;
              }
              numbers.set(parsed.data.number, parsed.data.pull_request ? "pull_request" : "issue");
            }
          }
          for (const [reason, enabled, qualifier] of discoveries) {
            if (!enabled) continue;
            const items = yield* search(qualifier, position.baseline ? since : 0, nowMs);
            for (const item of items) {
              const parsed = threadSchema.safeParse(item);
              if (!parsed.success) {
                quarantineItem(quarantine, `discovery:${reason}`, item);
                continue;
              }
              const raw = parsed.data;
              const kind = raw.pull_request ? "pull_request" : "issue";
              numbers.set(raw.number, kind);
              const thread = snapshot(raw, kind);
              discovered.set(raw.number, thread);
              const date = timestamp(raw.updated_at);
              if (!Number.isFinite(date)) {
                quarantineItem(quarantine, `discovery:${reason}`, item);
                continue;
              }
              emit(triggers, thread, {
                semantic_key: `${prefix}discovery:${reason}:${raw.number}:${raw.updated_at}`,
                kind: `discovery_${reason}`,
                occurred_at_ms: date,
                actor_login: raw.user.login,
                actor_class: raw.user.type === "Bot" ? "bot" : "person",
                text: raw.body ?? null,
                metadata: { reason, actor_id: raw.user.id },
                url: thread.url,
              });
            }
          }
          // A thread Core no longer polls keeps its observations; compare against that copy.
          const missing = [...numbers.keys()].filter((number) => !saved.has(number));
          for (const thread of yield* input.stored(missing)) saved.set(thread.number, thread);
          const readThread = Effect.fn("GitHubSourceAdapter.thread")(function* (
            number: number,
            kind: ExternalThread["kind"],
          ) {
            const stored = saved.get(number);
            const previous = threadMemo(old.validators, number);
            const memo: ThreadMemo = validators();
            const observations: Record<string, Model["SourceObservation"]> = {
              ...stored?.observations,
            };
            const threadTriggers: Trigger[] = [];
            const threadQuarantine: unknown[] = [];
            const pages = (ci?: z.ZodType): PageMemo => ({ old: previous, next: memo, ci });
            const changed = (key: string, fingerprint: string) => {
              const prior = observations[key];
              if (prior?.fingerprint === fingerprint) return null;
              const revision = (prior?.revision ?? 0) + 1;
              observations[key] = { fingerprint, revision };
              return { revision, initial: !prior };
            };
            const base = `repos/${repository.name}`;
            const path = `${base}/${kind === "pull_request" ? "pulls" : "issues"}/${number}`;
            const response = yield* request(path, {
              ...pages(),
              revalidate:
                stored?.kind === kind &&
                previous.root !== undefined &&
                (kind === "issue" || Boolean(stored.head)),
            });
            const fresh = Effect.fnUntraced(function* (body: unknown) {
              const parsed = threadSchema.safeParse(body);
              if (!parsed.success)
                return yield* new SourceReadError({ reason: "malformed_thread" });
              const raw = parsed.data;
              if (
                raw.number !== number ||
                raw.html_url.toLowerCase() !==
                  `https://${source.config.host}/${repository.name}/${kind === "issue" ? "issues" : "pull"}/${number}`.toLowerCase()
              )
                return yield* new SourceReadError({ reason: "thread_identity" });
              const closedAt = raw.merged_at ?? raw.closed_at;
              return {
                raw,
                thread: { ...snapshot(raw, kind), observations },
                root: {
                  ...(closedAt ? { closed_at_ms: timestamp(closedAt) } : {}),
                  text: Array.from(raw.body ?? raw.title)
                    .slice(0, ROOT_EXCERPT_CHARS)
                    .join(""),
                  actor_login: raw.user.login,
                  labels: raw.labels?.map((label) => label.name) ?? [],
                } satisfies Root,
              };
            });
            // Unchanged since the last complete read: Core's copy and the kept root describe it.
            const {
              raw,
              thread,
              root,
            }: { raw: z.infer<typeof threadSchema> | null; thread: ExternalThread; root: Root } =
              response.body === null && stored && previous.root
                ? {
                    raw: null,
                    thread: { ...stored, head: stored.head ?? null, observations },
                    root: previous.root,
                  }
                : yield* fresh(response.body);
            memo.root = root;
            const observeEvents = Effect.fn("GitHubSourceAdapter.events")(function* (
              path: string,
              kind: string,
              head?: string,
              field?: string,
            ) {
              // Comment windows move with the watermark, so their pages are never revalidated.
              const windowed = kind === "comment" || kind === "review_comment";
              const items = yield* list(
                path,
                windowed ? undefined : pages(head ? eventSchema : undefined),
                field,
              );
              const ci = new Map<string, CiObservation>();
              let complete = true;
              const latestReview = new Map<string, number>();
              if (kind === "review")
                for (const item of items) {
                  const parsed = eventSchema.safeParse(item);
                  if (
                    parsed.success &&
                    parsed.data.user &&
                    ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(parsed.data.state ?? "")
                  )
                    latestReview.set(parsed.data.user.login, parsed.data.id);
                }
              for (const item of items) {
                if (kind === "lifecycle") {
                  const discriminator = z.object({ event: z.string() }).safeParse(item);
                  if (!discriminator.success) {
                    quarantineItem(threadQuarantine, path, item);
                    continue;
                  }
                  if (!lifecycle.has(discriminator.data.event)) continue;
                }
                const parsed = eventSchema.safeParse(item);
                if (!parsed.success) {
                  quarantineItem(threadQuarantine, path, item);
                  complete = false;
                  continue;
                }
                const raw = parsed.data;
                if (kind === "review" && raw.state === "PENDING") continue;
                if (kind === "lifecycle" && (!raw.event || !lifecycle.has(raw.event))) continue;
                const remoteTime = timestamp(
                  raw.updated_at ??
                    raw.submitted_at ??
                    raw.completed_at ??
                    raw.created_at ??
                    raw.started_at,
                );
                const hasRemoteTime = Number.isFinite(remoteTime);
                const time =
                  head && !hasRemoteTime ? (position.baseline ? nowMs : boundary - 1) : remoteTime;
                if (!Number.isFinite(time)) {
                  quarantineItem(threadQuarantine, path, item);
                  continue;
                }
                const actor = raw.user ?? raw.actor;
                const state = raw.conclusion ?? raw.state ?? raw.status ?? raw.event ?? "";
                const text = raw.body ?? null;
                const fingerprint = digest(
                  jsonString([state, text, raw.updated_at, raw.completed_at]),
                );
                const observationKey = `${kind}:${raw.id}:${head ?? ""}`;
                const observation = windowed
                  ? { revision: 1, initial: true }
                  : changed(observationKey, fingerprint);
                const occurredAt =
                  (head || kind === "review") &&
                  observation &&
                  !observation.initial &&
                  position.baseline
                    ? nowMs
                    : time;
                const url = raw.html_url ?? raw.details_url ?? raw.target_url ?? thread.url;
                if (head) {
                  // The statuses endpoint returns newest first. Keep every historical Trigger,
                  // but use only the current status per context to decide whether CI has settled.
                  const context =
                    kind === "status" ? (raw.context ?? "default").toLowerCase() : String(raw.id);
                  if (!ci.has(context))
                    ci.set(context, {
                      version: `${observationKey}:${observations[observationKey]!.revision}`,
                      outcome: ciOutcome(kind, raw),
                      time: observation || hasRemoteTime ? occurredAt : boundary - 1,
                      name:
                        raw.name ||
                        raw.context ||
                        (kind === "check" ? `Check #${raw.id}` : "Commit status"),
                      url,
                    });
                }
                if (!observation) continue;
                const key =
                  kind === "check" || kind === "status"
                    ? `check:${kind}:${raw.id}:${head}:${state}:${observation.revision}`
                    : kind === "lifecycle"
                      ? `lifecycle:timeline:${raw.id}:${raw.event}`
                      : `${kind}:${raw.id}:${state}:${raw.updated_at ?? raw.submitted_at ?? raw.created_at}:${digest(text ?? "")}`;
                emit(threadTriggers, thread, {
                  semantic_key: prefix + key,
                  kind: kind === "lifecycle" ? raw.event! : kind,
                  occurred_at_ms: occurredAt,
                  actor_login: actor?.login ?? "GitHub",
                  actor_class:
                    kind === "check" || kind === "status"
                      ? "ci"
                      : actor?.type === "Bot"
                        ? "bot"
                        : "person",
                  text,
                  metadata: {
                    thread_root: root,
                    label: raw.label?.name ?? null,
                    labels: root.labels,
                    comment_id: kind === "comment" ? String(raw.id) : null,
                    state,
                    effective:
                      kind === "review" && actor ? latestReview.get(actor.login) === raw.id : false,
                    actor_id: actor?.id ?? null,
                    thread_state: thread.state,
                    head_sha: head ?? null,
                    name: raw.name ?? raw.context ?? null,
                    observed_revision: observation.revision,
                  },
                  url,
                });
              }
              return complete ? [...ci.values()] : null;
            });
            const commentsSince = encodeURIComponent(
              DateTime.formatIso(DateTime.makeUnsafe(previous.since ?? since)),
            );
            const change = raw
              ? changed(
                  `thread:${number}`,
                  jsonString([raw.state, raw.draft ?? false, Boolean(raw.merged_at)]),
                )
              : null;
            yield* observeEvents(
              `${base}/issues/${number}/comments?since=${commentsSince}&per_page=100`,
              "comment",
            );
            yield* observeEvents(`${base}/issues/${number}/timeline?per_page=100`, "lifecycle");
            if (raw && change) {
              const previousSnapshot = stored?.observations[`thread:${number}`]?.fingerprint;
              const previousState = previousSnapshot
                ? (parseJson(previousSnapshot) as [string, boolean, boolean])
                : null;
              const event = raw.merged_at
                ? "merged"
                : raw.state === "closed"
                  ? "closed"
                  : raw.draft
                    ? "convert_to_draft"
                    : previousState?.[1]
                      ? "ready_for_review"
                      : previousState?.[0] === "closed"
                        ? "reopened"
                        : "opened";
              // A recovered snapshot can be our first evidence of a merge, long after it happened.
              const occurredAt =
                root.closed_at_ms ??
                (position.baseline && !change.initial ? nowMs : timestamp(raw.created_at));
              if (!threadTriggers.some((trigger) => trigger.kind === event))
                emit(threadTriggers, thread, {
                  semantic_key: `${prefix}lifecycle:observed:${number}:${change.revision}:${event}`,
                  kind: event,
                  occurred_at_ms: occurredAt,
                  actor_login: raw.user.login,
                  actor_class: raw.user.type === "Bot" ? "bot" : "person",
                  text: raw.body ?? raw.title,
                  metadata: { observed_revision: change.revision, labels: root.labels },
                  url: thread.url,
                });
            }
            if (kind === "pull_request") {
              yield* observeEvents(`${base}/pulls/${number}/reviews?per_page=100`, "review");
              yield* observeEvents(
                `${base}/pulls/${number}/comments?since=${commentsSince}&per_page=100`,
                "review_comment",
              );
              const head = raw ? raw.head?.sha : thread.head?.sha;
              if (!head) return yield* new SourceReadError({ reason: "pull_request_head_missing" });
              const checks = yield* observeEvents(
                `${base}/commits/${head}/check-runs?per_page=100`,
                "check",
                head,
                "check_runs",
              );
              const statuses = yield* observeEvents(
                `${base}/commits/${head}/statuses?per_page=100`,
                "status",
                head,
              );
              forgetEarlierHeads(observations, head);
              const ci = checks && statuses ? [...checks, ...statuses] : [];
              // A workflow adds jobs as earlier ones finish, so its check suite decides when CI
              // is done. GitHub can leave a suite without check runs queued forever; it gates nothing.
              const settled =
                ci.length > 0 &&
                ci.every((check) => check.outcome !== null) &&
                (yield* list(
                  `${base}/commits/${head}/check-suites?per_page=100`,
                  pages(suiteSchema),
                  "check_suites",
                )).every((item) => {
                  const suite = suiteSchema.safeParse(item);
                  if (!suite.success) quarantineItem(threadQuarantine, "check_suites", item);
                  return (
                    suite.success &&
                    (suite.data.latest_check_runs_count === 0 || suite.data.status === "completed")
                  );
                });
              const fingerprint = digest(jsonString(ci.map((check) => check.version).sort()));
              if (settled && changed(`ci_finished:${head}`, fingerprint)) {
                const { state, text } = ciSummary(ci);
                emit(threadTriggers, thread, {
                  semantic_key: `${prefix}ci_finished:${number}:${head}:${fingerprint}`,
                  kind: "ci_finished",
                  occurred_at_ms: ci.reduce(
                    (latest, check) => Math.max(latest, check.time),
                    -Infinity,
                  ),
                  actor_login: "GitHub",
                  actor_class: "ci",
                  text,
                  metadata: { head_sha: head, state },
                  url: thread.url,
                });
              }
            }
            return { thread, memo, triggers: threadTriggers, quarantine: threadQuarantine };
          });
          for (const [number, kind] of numbers) {
            const outcome = yield* Effect.result(readThread(number, kind));
            if (outcome._tag === "Success") {
              read.set(number, outcome.success.thread);
              threadMemos.set(number, outcome.success.memo);
              triggers.push(...outcome.success.triggers);
              quarantine.push(...outcome.success.quarantine);
              continue;
            }
            const error = outcome.failure;
            if (repositoryWideReasons.has(error.reason)) return yield* error;
            // One unreadable thread waits with its own comment window; the repository moves on.
            const previous = threadMemo(old.validators, number);
            threadMemos.set(number, { ...previous, since: previous.since ?? since });
            threadFailures.push({
              number,
              reason: error.reason,
              evidence: error.status === undefined ? {} : { status: error.status },
            });
          }
          const threads: ExternalThread[] = [];
          for (const number of numbers.keys()) {
            const stored = saved.get(number);
            const current = read.get(number) ?? (stored ? undefined : discovered.get(number));
            if (!current) continue;
            const thread = {
              ...current,
              observation_revision: stored?.observation_revision ?? 0,
            };
            // Core keeps unchanged threads; only a live Workspace's head is sent so Core links it.
            if (!stored || workspaceHeads.has(number) || !sameObservation(stored, thread))
              threads.push(thread);
          }
          const nextValidators: Record<string, string> = {};
          for (const [path, value] of Object.entries(repositoryMemo.next.etag))
            nextValidators[`etag:${path}`] = value;
          for (const [path, value] of Object.entries(repositoryMemo.next.next))
            nextValidators[`next:${path}`] = value;
          for (const [number, memo] of threadMemos)
            nextValidators[`thread:${number}`] = jsonString(memo);
          return {
            threads,
            triggers,
            cursor: {
              baseline_at_ms: old.baseline_at_ms,
              watermark_ms: nowMs,
              validators: nextValidators,
              continuation: null,
            },
            delayMs,
            quarantine,
            threadFailures,
          } satisfies PollResult;
        }),
    ).pipe(
      Effect.mapError(
        (error) =>
          new SourceReadError({
            reason: error.reason,
            retryAtMs: Math.max(nowMs + delayMs, error.retryAtMs ?? 0),
            ...(error.status === undefined ? {} : { status: error.status }),
          }),
      ),
    );
  });
  return { verify, repository, verifyThread, poll };
};
/** Follow only same-host API pagination; a Link header cannot redirect a pinned credential. */
export function nextPage(link: string | undefined, host: string): string | undefined {
  const next = link
    ?.split(",")
    .find((part) => /;\s*rel="next"/.test(part))
    ?.match(/<([^>]+)>/)?.[1];
  if (!next) return undefined;
  const url = new URL(next);
  const apiHost = host === "github.com" ? "api.github.com" : host;
  const root = host === "github.com" ? "/" : "/api/v3/";
  if (
    url.protocol !== "https:" ||
    url.host !== apiHost ||
    url.username ||
    url.password ||
    !url.pathname.startsWith(root)
  )
    throw new Error("Invalid GitHub pagination target");
  return url.pathname.slice(root.length) + url.search;
}
export const live = Layer.effect(
  GitHubSourceAdapter,
  Effect.gen(function* () {
    return makeGitHubSourceAdapter(yield* GitHubApi, yield* GitHubAccount);
  }),
);
