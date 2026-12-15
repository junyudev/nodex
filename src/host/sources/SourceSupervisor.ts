import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { components } from "@nodex/core-protocol";
import type {
  SourceRepositoryHealth,
  SourcesSettingsSnapshot,
  UpdateSourceSettingsInput,
} from "../../shared/sources";
import type { ProjectWorkspaceApplyResult } from "../../main/core-client/types";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { createOperationId } from "../../main/core-runtime/operation-identity";
import { CodexGitProbe } from "../../main/codex-application/CodexGitProbe";
import { canonicalRepositoryUrl } from "../../main/agent-backend/PageWorkspaceApplication";
import {
  GitHubSourceAdapter,
  SourceReadError,
  type Source,
  type Repository,
  type Position,
  type ExternalThread,
  type PollResult,
  type Trigger,
} from "./GitHubSourceAdapter";
import { readSources } from "./SourceCatalog";
type Model = components["schemas"];
export class SourceSupervisorError extends Schema.TaggedError<SourceSupervisorError>()(
  "SourceSupervisorError",
  { message: Schema.String },
) {}
export class SourceSupervisor extends Context.Service<
  SourceSupervisor,
  {
    snapshot: Effect.Effect<SourcesSettingsSnapshot, SourceSupervisorError>;
    automationOptions: Effect.Effect<
      readonly import("../../shared/sources").SourceOption[],
      SourceSupervisorError
    >;
    connect: Effect.Effect<ProjectWorkspaceApplyResult, SourceSupervisorError>;
    update: (
      input: UpdateSourceSettingsInput,
    ) => Effect.Effect<ProjectWorkspaceApplyResult, SourceSupervisorError>;
    sweep: Effect.Effect<void, SourceSupervisorError>;
  }
>()("nodex/SourceSupervisor") {}
/** A failing repository is retried after one, two and four minutes, then about every five. */
export const SOURCE_RETRY_CEILING_MS = 5 * 60_000;
export const sourceBackoff = (failures: number, jitter: number) =>
  Math.ceil(
    Math.min(SOURCE_RETRY_CEILING_MS, 60_000 * 2 ** Math.min(Math.max(0, failures - 1), 3)) *
      (1 + jitter * 0.2),
  );
/** A lease Core refused for another reason than a live poll waits this long before another try. */
const CLAIM_COOLDOWN_MS = 30_000;
/** Core accepts requests up to 2 MiB; each part leaves room for its request envelope. */
const INGEST_PART_BYTES = 1536 * 1024;
const INGEST_PART_NODES = 50_000;
const jsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodedBytes = (value: unknown) => new TextEncoder().encode(jsonString(value)).length;
const jsonNodes = (value: unknown): number =>
  value !== null && typeof value === "object"
    ? Object.values(value).reduce<number>((count, item) => count + jsonNodes(item), 1)
    : 1;
const lifecycleRank = (trigger: Trigger) =>
  trigger.kind === "merged" ? 2 : trigger.kind === "closed" ? 1 : 0;
export interface IngestPart {
  readonly threads: ExternalThread[];
  readonly triggers: Trigger[];
  readonly quarantine: unknown[];
}
/**
 * Splits one read into parts Core accepts, so a read's size never decides whether it can commit.
 * Threads come first, so every Trigger finds its thread, and Triggers keep Core's order, so
 * milestones settle as they would in one batch. The last part also carries the position.
 */
export function ingestParts(
  result: Pick<PollResult, "threads" | "triggers" | "quarantine" | "cursor" | "threadFailures">,
  budget = { bytes: INGEST_PART_BYTES, nodes: INGEST_PART_NODES },
): IngestPart[] {
  const parts: IngestPart[] = [];
  let part: IngestPart = { threads: [], triggers: [], quarantine: [] };
  let bytes = 0;
  let nodes = 0;
  const close = () => {
    parts.push(part);
    part = { threads: [], triggers: [], quarantine: [] };
    bytes = 0;
    nodes = 0;
  };
  const add = <K extends keyof IngestPart>(key: K, item: IngestPart[K][number], limit: number) => {
    const size = encodedBytes(item);
    const count = jsonNodes(item);
    const filled =
      part.threads.length + part.triggers.length + part.quarantine.length > 0 &&
      (bytes + size > budget.bytes || nodes + count > budget.nodes || part[key].length >= limit);
    if (filled) close();
    (part[key] as unknown[]).push(item);
    bytes += size;
    nodes += count;
  };
  for (const thread of result.threads) add("threads", thread, 500);
  const triggers = [...result.triggers].sort(
    (left, right) =>
      left.occurred_at_ms - right.occurred_at_ms ||
      lifecycleRank(left) - lifecycleRank(right) ||
      (left.semantic_key < right.semantic_key
        ? -1
        : left.semantic_key > right.semantic_key
          ? 1
          : 0),
  );
  for (const trigger of triggers) add("triggers", trigger, 1000);
  for (const item of result.quarantine) add("quarantine", item, 100);
  const tail = [result.cursor, result.threadFailures];
  if (bytes + encodedBytes(tail) > budget.bytes || nodes + jsonNodes(tail) > budget.nodes) close();
  parts.push(part);
  return parts;
}
/** A failed check Core has not recorded yet. It keeps its retry time until Core records it. */
interface UnrecordedFailure {
  readonly revision: number;
  readonly token: string | null;
  readonly kind: string;
  readonly evidence: { readonly [key: string]: unknown };
  readonly retryAtMs: number;
  readonly failures: number;
}
const unavailable = () =>
  new SourceSupervisorError({ message: "Sources are unavailable. Retry shortly." });
export const make = Effect.gen(function* () {
  const core = yield* CoreModules;
  const github = yield* GitHubSourceAdapter;
  const git = yield* CodexGitProbe;
  const gate = yield* Semaphore.make(1);
  const read = (read: Model["SourceRead"]) =>
    core.workspace.read({ kind: "sources", read }, undefined, null).pipe(
      Effect.flatMap((snapshot) =>
        snapshot.value.kind === "sources"
          ? Effect.succeed(snapshot.value.value)
          : Effect.fail(unavailable()),
      ),
      Effect.mapError(unavailable),
    );
  // Failures Core has not recorded and leases Core refused wait here, per repository partition.
  const unrecorded = new Map<string, UnrecordedFailure>();
  const cooldowns = new Map<string, number>();
  const command = (command: Model["SourceCommand"]) =>
    Effect.suspend(() =>
      core.workspace.apply(
        { operationId: createOperationId("source"), intent: { kind: "source", command } },
        undefined,
        null,
      ),
    );
  const apply = (value: Model["SourceCommand"]) =>
    command(value).pipe(Effect.mapError(unavailable));
  const allSources = readSources(core).pipe(Effect.mapError(unavailable));
  const positions = Effect.fn("Sources.positions")(function* (sourceId: string) {
    const positions: Position[] = [];
    let after: string | null = null;
    while (true) {
      const value: Model["SourceReadValue"] = yield* read({
        kind: "positions",
        source_id: sourceId,
        after_partition: after,
        limit: 100,
      });
      if (value.kind !== "positions") return yield* unavailable();
      positions.push(...value.positions);
      if (value.positions.length < 100) return positions;
      after = value.positions.at(-1)!.partition;
    }
  });
  const problems = Effect.fn("Sources.problems")(function* (sourceId: string) {
    const problems: Model["SourceProblem"][] = [];
    let after: string | null = null;
    while (true) {
      const value: Model["SourceReadValue"] = yield* read({
        kind: "open_problems",
        source_id: sourceId,
        after_id: after,
        limit: 100,
      });
      if (value.kind !== "open_problems") return yield* unavailable();
      problems.push(...value.problems);
      if (value.problems.length < 100) return problems;
      after = value.problems.at(-1)!.id;
    }
  });
  const defaultRepositories = Effect.fn("Sources.defaults")(function* (
    host: string,
    account: string,
  ) {
    const names = new Set<string>();
    let cursor: string | null = null;
    while (true) {
      const value: import("../../main/core-client/types").ProjectWorkspaceReadSnapshot =
        yield* core.workspace
          .read(
            {
              kind: "project_window",
              include_archived: false,
              window: { after: cursor, first: 100 },
            },
            undefined,
            null,
          )
          .pipe(Effect.mapError(unavailable));
      if (value.value.kind !== "project_window") return yield* unavailable();
      for (const project of value.value.projects.items) {
        for (const source of project.sources) {
          const remotes =
            source.kind === "repository"
              ? []
              : ((yield* git.readPath(source.path, ["remote"]))?.split("\n").filter(Boolean) ?? []);
          const urls =
            source.kind === "repository"
              ? [source.remote]
              : yield* Effect.forEach(remotes, (name) =>
                  git.readPath(source.path, ["remote", "get-url", name]),
                );
          for (const remote of urls) {
            const canonical = canonicalRepositoryUrl(remote);
            if (!canonical) continue;
            const url = new URL(canonical);
            if (url.hostname === host && /^\/[^/]+\/[^/]+$/.test(url.pathname))
              names.add(url.pathname.slice(1));
          }
        }
      }
      cursor = value.value.projects.next_cursor ?? null;
      if (!cursor) break;
    }
    return yield* Effect.forEach(
      [...names].sort(),
      (name) => github.repository(host, name, account),
      { concurrency: 1 },
    );
  });
  const threadWindow = Effect.fn("Sources.threads")(function* (
    source: Source,
    repo: Repository,
    filter: { readonly polled_only?: boolean; readonly numbers?: readonly number[] },
  ) {
    const threads: ExternalThread[] = [];
    let after: string | null = null;
    while (true) {
      const value: Model["SourceReadValue"] = yield* read({
        kind: "threads",
        host: source.config.host,
        repository_id: repo.id,
        after_id: after,
        limit: 100,
        ...filter,
      });
      if (value.kind !== "threads") return yield* unavailable();
      threads.push(...value.threads);
      if (value.threads.length < 100) return threads;
      after = value.threads.at(-1)!.id;
    }
  });
  const storedThreads = (source: Source, repo: Repository) => (numbers: readonly number[]) =>
    Effect.forEach(
      Array.from({ length: Math.ceil(numbers.length / 100) }, (_, page) =>
        numbers.slice(page * 100, page * 100 + 100),
      ),
      (page) => threadWindow(source, repo, { numbers: page }),
      { concurrency: 1 },
    ).pipe(
      Effect.map((pages) => pages.flat()),
      Effect.mapError(() => new SourceReadError({ reason: "core_unavailable" })),
    );
  const ownPrNumbers = Effect.fn("Sources.ownPrNumbers")(function* (
    source: Source,
    repo: Repository,
  ) {
    const numbers: number[] = [];
    let after: string | null = null;
    while (true) {
      const value: Model["SourceReadValue"] = yield* read({
        kind: "known_pull_requests",
        after_page_id: after,
        limit: 100,
      });
      if (value.kind !== "known_pull_requests") return yield* unavailable();
      // Merged and closed pull requests stay polled through their follows while work is open.
      for (const pr of value.pull_requests) {
        if (
          pr.state === "OPEN" &&
          canonicalRepositoryUrl(pr.repository)?.toLowerCase() ===
            `https://${source.config.host}/${repo.name}`.toLowerCase()
        )
          numbers.push(pr.number);
      }
      if (value.pull_requests.length < 100) return numbers;
      after = value.pull_requests.at(-1)!.page_id;
    }
  });
  const workspaceBranches = Effect.fn("Sources.workspaceBranches")(function* (
    source: Source,
    repo: Repository,
  ) {
    const branches: string[] = [];
    let after: string | null = null;
    while (true) {
      const result: import("../../main/core-client/types").ProjectWorkspaceReadSnapshot =
        yield* core.workspace
          .read(
            { kind: "page_workspace_window", after_workspace_id: after, limit: 100 },
            undefined,
            null,
          )
          .pipe(Effect.mapError(unavailable));
      if (result.value.kind !== "page_workspace_window") return yield* unavailable();
      for (const workspace of result.value.workspaces)
        if (
          (workspace.lifecycle === "preparing" || workspace.lifecycle === "ready") &&
          workspace.repository_url?.toLowerCase() ===
            `https://${source.config.host}/${repo.name}`.toLowerCase()
        )
          branches.push(workspace.branch_name);
      if (result.value.workspaces.length < 100) return [...new Set(branches)];
      after = result.value.workspaces.at(-1)!.workspace_id;
    }
  });
  const recordFailure = Effect.fn("Sources.recordFailure")(function* (
    source: Source,
    repo: Repository,
    failure: UnrecordedFailure,
  ) {
    const key = `${source.id}\u0000${repo.id}`;
    return yield* command({
      kind: "record_source_failure",
      source_id: source.id,
      config_revision: failure.revision,
      partition: `repo:${repo.id}`,
      lease_token: failure.token,
      problem_kind: failure.kind,
      evidence: failure.evidence,
      retry_at_ms: failure.retryAtMs,
    }).pipe(
      Effect.andThen(Effect.sync(() => unrecorded.delete(key))),
      Effect.as(true),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logError(
            `Could not record that GitHub failed to check ${repo.name}; recording again next cycle`,
            cause,
          ).pipe(Effect.andThen(Effect.sync(() => unrecorded.set(key, failure))), Effect.as(false)),
      ),
    );
  });
  const failed = Effect.fn("Sources.failed")(function* (
    source: Source,
    repo: Repository,
    token: string,
    failures: number,
    cause: Cause.Cause<unknown>,
  ) {
    const error = Option.getOrUndefined(Cause.findErrorOption(cause));
    const read = Schema.is(SourceReadError)(error) ? error : null;
    const reason = read?.reason ?? "poll_failed";
    if (read) yield* Effect.logWarning(`GitHub could not check ${repo.name}`, { reason });
    else yield* Effect.logError(`GitHub polling failed for ${repo.name}`, cause);
    const now = yield* Clock.currentTimeMillis;
    const jitter = yield* Random.next;
    yield* recordFailure(source, repo, {
      revision: source.revision,
      token,
      kind: reason,
      evidence: { reason, ...(read?.status === undefined ? {} : { status: read.status }) },
      retryAtMs: Math.ceil(
        Math.max(now + sourceBackoff(failures + 1, jitter), read?.retryAtMs ?? 0),
      ),
      failures: failures + 1,
    });
  });
  /** Polls one repository. Every outcome is recorded or logged; nothing here stops the sweep. */
  const pollPartition = Effect.fn("Sources.pollPartition")(function* (
    source: Source,
    repo: Repository,
    saved: Position | undefined,
  ) {
    const partition = `repo:${repo.id}`;
    const key = `${source.id}\u0000${repo.id}`;
    const now = yield* Clock.currentTimeMillis;
    // A failure of an earlier configuration no longer describes this repository's polling.
    if (unrecorded.get(key)?.revision !== source.revision) unrecorded.delete(key);
    const pending = unrecorded.get(key);
    if (pending && (!(yield* recordFailure(source, repo, pending)) || pending.retryAtMs > now))
      return;
    if ((cooldowns.get(key) ?? 0) > now) return;
    // Another poll still holds this repository; its own outcome settles it.
    if (saved?.lease_token && (saved.lease_expires_at_ms ?? 0) > now) return;
    const token = createOperationId("source-lease");
    const claim = command({
      kind: "claim_source_partition",
      source_id: source.id,
      config_revision: source.revision,
      partition,
      lease_token: token,
      lease_duration_ms: 120000,
    });
    const claimed = yield* claim.pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning(`GitHub polling could not start for ${repo.name}`, error).pipe(
          Effect.andThen(Effect.sync(() => cooldowns.set(key, now + CLAIM_COOLDOWN_MS))),
          Effect.as(false),
        ),
      ),
    );
    if (!claimed) return;
    cooldowns.delete(key);
    const process = Effect.gen(function* () {
      const position = (yield* positions(source.id)).find((p) => p.partition === partition);
      if (!position) return yield* unavailable();
      const result = yield* github.poll({
        source,
        repository: repo,
        position,
        known: yield* threadWindow(source, repo, { polled_only: true }),
        stored: storedThreads(source, repo),
        pullRequestNumbers: yield* ownPrNumbers(source, repo),
        workspaceBranches: yield* workspaceBranches(source, repo),
        watchRepositoryEvents: yield* read({
          kind: "event_automation_watching",
          source_id: source.id,
          repository: repo.name,
        }).pipe(Effect.map((v) => v.kind === "event_automation_watching" && v.enabled)),
        nowMs: yield* Clock.currentTimeMillis,
      });
      const parts = ingestParts(result);
      const nextPollAtMs = Math.ceil((yield* Clock.currentTimeMillis) + result.delayMs);
      for (const [index, part] of parts.entries()) {
        const last = index === parts.length - 1;
        yield* command({
          kind: "ingest_source_batch",
          source_id: source.id,
          config_revision: source.revision,
          partition,
          expected_position: position.revision + index,
          lease_token: token,
          threads: part.threads,
          triggers: part.triggers,
          quarantine: part.quarantine,
          next_position: last ? result.cursor : null,
          next_poll_at_ms: last ? nextPollAtMs : 0,
          thread_failures: last ? result.threadFailures : [],
        });
      }
      yield* command({
        kind: "record_source_success",
        source_id: source.id,
        config_revision: source.revision,
        partition,
        lease_token: token,
      });
    });
    // A failed renewal interrupts the read before it can commit under a retired lease.
    const renew = Effect.sleep("30 seconds").pipe(
      Effect.andThen(claim),
      Effect.repeat(Schedule.spaced("30 seconds")),
      Effect.andThen(Effect.never),
    );
    yield* Effect.raceFirst(process, renew).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          failed(
            source,
            repo,
            token,
            Math.max(saved?.consecutive_failures ?? 0, pending?.failures ?? 0),
            cause,
          ),
      ),
    );
  });
  const sweep = gate
    .withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        for (const source of yield* allSources) {
          if (!source.enabled) continue;
          const saved = yield* positions(source.id);
          for (const repo of source.config.repositories) {
            if (!repo.enabled) continue;
            const position = saved.find((p) => p.partition === `repo:${repo.id}`);
            if (position && position.next_poll_at_ms > now) continue;
            yield* pollPartition(source, repo, position);
          }
        }
      }),
    )
    .pipe(Effect.mapError(unavailable));
  const connect = Effect.gen(function* () {
    const current = (yield* allSources).find((s) => s.config.host === "github.com");
    const account = yield* github.verify("github.com", current?.config.account_login);
    const defaults = yield* defaultRepositories("github.com", account.login);
    const repos = new Map((current?.config.repositories ?? []).map((r) => [r.id, r]));
    for (const repo of defaults)
      repos.set(repo.id, { ...repo, enabled: repos.get(repo.id)?.enabled ?? true });
    return yield* apply({
      kind: "configure_source",
      source_id: current?.id ?? `github:github.com:${account.id}`,
      expected_revision: current?.revision ?? 0,
      enabled: true,
      config: {
        host: "github.com",
        account_login: account.login,
        account_id: account.id,
        credential_ref: `gh:github.com:${account.login}`,
        repositories: [...repos.values()],
        discovery: current?.config.discovery ?? {
          assigned: true,
          review_requests: true,
          mentions: true,
        },
      },
    });
  }).pipe(
    Effect.mapError(
      (error) =>
        new SourceSupervisorError({
          message: Schema.is(SourceReadError)(error)
            ? "Install GitHub CLI and run gh auth login, then reconnect."
            : "GitHub could not be connected. Retry shortly.",
        }),
    ),
  );
  const update = (input: UpdateSourceSettingsInput) =>
    Effect.gen(function* () {
      const current = (yield* allSources).find((s) => s.id === input.sourceId);
      if (!current || current.revision !== input.expectedRevision)
        return yield* new SourceSupervisorError({
          message: "Source settings changed. Reload and try again.",
        });
      const repos = new Map(current.config.repositories.map((r) => [r.id, r]));
      if (input.repositories.some((choice) => !repos.has(choice.id)))
        for (const repo of yield* defaultRepositories(
          current.config.host,
          current.config.account_login,
        ).pipe(Effect.orElseSucceed(() => [])))
          repos.set(repo.id, { ...repo, enabled: repos.get(repo.id)?.enabled ?? true });
      const selected = input.repositories.map((choice) => {
        const repo = repos.get(choice.id);
        return repo ? { ...repo, enabled: choice.enabled } : null;
      });
      if (selected.some((r) => !r))
        return yield* new SourceSupervisorError({
          message: "Choose an available Project repository.",
        });
      return yield* apply({
        kind: "configure_source",
        source_id: current.id,
        expected_revision: input.expectedRevision,
        enabled: input.enabled,
        config: {
          ...current.config,
          repositories: selected.filter((r): r is Repository => r !== null),
          discovery: input.discovery,
        },
      });
    }).pipe(
      Effect.mapError((error) => (Schema.is(SourceSupervisorError)(error) ? error : unavailable())),
    );
  const snapshot = Effect.gen(function* (): Effect.fn.Return<
    SourcesSettingsSnapshot,
    SourceSupervisorError
  > {
    const source = (yield* allSources).find((s) => s.config.host === "github.com") ?? null;
    if (!source) {
      const account = yield* github.verify("github.com").pipe(Effect.orElseSucceed(() => null));
      return {
        source: null,
        account,
        connection: account ? "connected" : "reconnect",
        repositories: [],
        problems: [],
        readAtMs: yield* Clock.currentTimeMillis,
      };
    }
    const connected = yield* github.verify(source.config.host, source.config.account_login).pipe(
      Effect.map((a) => a.id === source.config.account_id),
      Effect.orElseSucceed(() => false),
    );
    const saved = yield* positions(source.id);
    const defaults = connected
      ? yield* defaultRepositories(source.config.host, source.config.account_login).pipe(
          Effect.orElseSucceed(() => []),
        )
      : [];
    const repos = new Map(source.config.repositories.map((r) => [r.id, r]));
    for (const repo of defaults)
      if (!repos.has(repo.id)) repos.set(repo.id, { ...repo, enabled: false });
    const open = yield* problems(source.id);
    // Each repository reports its own health, so one failing repository is never hidden.
    const health = (repo: Repository): SourceRepositoryHealth => {
      const position = saved.find((p) => p.partition === `repo:${repo.id}`);
      const scope = `${source.id}:repo:${repo.id}`;
      return {
        lastSuccessAtMs: position?.last_success_at_ms ?? null,
        consecutiveFailures: position?.consecutive_failures ?? 0,
        problem:
          open.find((problem) => problem.scope === scope) ??
          open.find((problem) => problem.scope.startsWith(`${scope}:thread:`)) ??
          null,
      };
    };
    return {
      source,
      account: connected
        ? { login: source.config.account_login, id: source.config.account_id }
        : null,
      connection: connected ? "connected" : "reconnect",
      repositories: [...repos.values()].map((repo) => ({ ...repo, health: health(repo) })),
      problems: open,
      readAtMs: yield* Clock.currentTimeMillis,
    };
  });
  return SourceSupervisor.of({
    snapshot,
    automationOptions: allSources.pipe(
      Effect.map((sources) =>
        sources.map((s) => ({
          id: s.id,
          label: `GitHub · ${s.config.account_login} · ${s.config.host}`,
        })),
      ),
    ),
    connect,
    update,
    sweep,
  });
});
export const live = Layer.effect(
  SourceSupervisor,
  Effect.gen(function* () {
    const supervisor = yield* make;
    // Each repository records its own failures; the loop outlives any one sweep.
    yield* supervisor.sweep.pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Cause.hasDies(cause)
            ? Effect.logError("GitHub polling sweep failed", cause)
            : Effect.logDebug("GitHub polling is waiting for Core", cause),
      ),
      Effect.repeat(Schedule.spaced("1 second")),
      Effect.forkScoped,
    );
    return supervisor;
  }),
);
