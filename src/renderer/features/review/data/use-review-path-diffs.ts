import { getIntl } from "@/lib/i18n";
import {
  hashKey,
  keepPreviousData,
  queryOptions,
  skipToken,
  useQueries,
  useQuery,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useState, useSyncExternalStore } from "react";
import type { GitReviewFileSummary, GitReviewSnapshot, ReviewDiffEntry } from "@/lib/types";
import { requestReviewDiffPath, StaleReviewSnapshot } from "./review-diff-batcher";
import type { GitWorkerQueryClient } from "./git-query";

const REVIEW_PATH_DIFF_STALE_TIME_MS = 5_000;
const REVIEW_PATH_DIFF_GC_MS = 60_000;
const REVIEW_PATH_DIFF_RETRY_COUNT = 3;
const REVIEW_PATH_DIFF_RETRY_BASE_DELAY_MS = 300;
const REVIEW_PATH_DIFF_RETRY_MAX_DELAY_MS = 2_000;

export interface ReviewPathDiffState {
  data: ReviewDiffEntry | null;
  error: Error | null;
  isFetching: boolean;
}

interface ReviewPathDiffQueryResult {
  data?: ReviewDiffEntry;
  error: unknown;
  isFetching: boolean;
}

interface ReviewPathDiffQueryInput {
  commitSha: string | null;
  commonDir: string | null;
  enabled: boolean;
  hideWhitespace: boolean;
  client: GitWorkerQueryClient;
  onStaleSnapshot: () => void;
  root: string | null;
  snapshot: GitReviewSnapshot | null;
}

interface ReviewInitialDiffGroup {
  entries: ReadonlyMap<string, ReviewDiffEntry>;
}

interface ReviewStaleRecoveryState {
  generation: number;
  paths: ReadonlySet<string>;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function isStaleSnapshotError(error: unknown): boolean {
  return error instanceof StaleReviewSnapshot;
}

function shouldRetryReviewPathDiff(failureCount: number, error: unknown): boolean {
  return (
    failureCount < REVIEW_PATH_DIFF_RETRY_COUNT &&
    !isAbortError(error) &&
    !isStaleSnapshotError(error)
  );
}

function reviewPathDiffRetryDelay(attempt: number): number {
  return Math.min(
    REVIEW_PATH_DIFF_RETRY_BASE_DELAY_MS * 2 ** attempt,
    REVIEW_PATH_DIFF_RETRY_MAX_DELAY_MS,
  );
}

type ReviewComparison = readonly [
  host: "local",
  commonDir: string | null,
  root: string | null,
  cwd: string,
  source: GitReviewSnapshot["source"],
  baseRef: string | null,
  commitSha: string | null,
  hideWhitespace: boolean,
];
type ReviewPathIdentity = readonly [
  path: string,
  previousPath: string | null,
  status: GitReviewFileSummary["status"],
  revision: string | null,
];
type ReviewPathKey = readonly ["review", "path-diff", ReviewComparison, ReviewPathIdentity];
type ReviewGroupKey = readonly [
  "review",
  "initial-path-diffs",
  ReviewComparison | null,
  "tracked" | "untracked",
  readonly ReviewPathIdentity[],
];

function reviewFileIdentity(file: GitReviewFileSummary): ReviewPathIdentity {
  return [file.path, file.previousPath, file.status, file.revision];
}

const reviewPathIdentityKey = (path: ReviewPathIdentity) => hashKey(path);

class ReviewPathGenerationStale extends StaleReviewSnapshot {
  readonly paths: ReadonlySet<string>;

  constructor(
    readonly generation: number,
    paths: readonly ReviewPathIdentity[],
  ) {
    super();
    this.paths = new Set(paths.map(reviewPathIdentityKey));
  }
}

const reviewQueryPolicy = {
  gcTime: REVIEW_PATH_DIFF_GC_MS,
  refetchOnMount: false,
  refetchOnWindowFocus: false,
  retry: shouldRetryReviewPathDiff,
  retryDelay: reviewPathDiffRetryDelay,
} as const;

function reviewGeneration(meta: QueryFunctionContext["meta"]): number {
  const generation = meta?.snapshotGeneration;
  if (typeof generation !== "number" || generation <= 0)
    throw new Error("Missing review diff snapshot generation");
  return generation;
}

/** The worker port and protocol inputs are the only things an inactive diff query can hold. */
function createReviewPathQueries(client: GitWorkerQueryClient) {
  async function readPath(
    comparison: ReviewComparison,
    file: ReviewPathIdentity,
    generation: number,
    signal: AbortSignal,
  ) {
    const [, , , cwd, source, baseRef, commitSha, hideWhitespace] = comparison;
    const [path, previousPath, status, revision] = file;
    const entry = await requestReviewDiffPath({
      bucketKey: JSON.stringify([comparison, generation]),
      request: {
        cwd,
        source,
        baseRef,
        commitSha,
        hideWhitespace,
        snapshotGeneration: generation,
        operationSource: "review_model",
      },
      path,
      previousPath,
      untracked: status === "untracked",
      status,
      revision,
      signal,
      client,
    });
    if (entry) return entry;
    throw new Error(
      getIntl().formatMessage(
        {
          id: "review.useReviewPathDiffs.loadPathFailed",
          defaultMessage: "Could not load review diff for {path}.",
        },
        { path },
      ),
    );
  }

  async function readSingle({ queryKey, meta, signal }: QueryFunctionContext<ReviewPathKey>) {
    const [, , comparison, file] = queryKey;
    const generation = reviewGeneration(meta);
    try {
      return await readPath(comparison, file, generation, signal);
    } catch (error) {
      if (isStaleSnapshotError(error)) throw new ReviewPathGenerationStale(generation, [file]);
      throw error;
    }
  }

  async function readGroup({
    queryKey,
    meta,
    signal,
  }: QueryFunctionContext<ReviewGroupKey>): Promise<ReviewInitialDiffGroup> {
    const [, , comparison, , files] = queryKey;
    const generation = reviewGeneration(meta);
    if (!comparison) throw new Error("Missing review diff comparison");
    const results = await Promise.allSettled(
      files.map((file) => readPath(comparison, file, generation, signal)),
    );
    const stale = files.filter((_, index) => {
      const result = results[index];
      return result?.status === "rejected" && isStaleSnapshotError(result.reason);
    });
    if (stale.length) throw new ReviewPathGenerationStale(generation, stale);
    const entries = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    return { entries: new Map(entries.map((entry) => [entry.path, entry])) };
  }

  return {
    group(
      comparison: ReviewComparison | null,
      group: "tracked" | "untracked",
      files: readonly GitReviewFileSummary[],
      snapshotGeneration: number,
    ) {
      const queryKey: ReviewGroupKey = [
        "review",
        "initial-path-diffs",
        comparison,
        group,
        comparison ? files.map(reviewFileIdentity) : [],
      ];
      return queryOptions({
        ...reviewQueryPolicy,
        queryKey,
        queryFn: comparison ? readGroup : skipToken,
        // Generation fences the read. Completed entries are reusable by file revision.
        meta: { snapshotGeneration },
        placeholderData: keepPreviousData,
        staleTime: Infinity,
      });
    },
    path(
      comparison: ReviewComparison,
      file: GitReviewFileSummary,
      snapshotGeneration: number,
      enabled: boolean,
    ) {
      const queryKey: ReviewPathKey = ["review", "path-diff", comparison, reviewFileIdentity(file)];
      return queryOptions({
        ...reviewQueryPolicy,
        queryKey,
        queryFn: readSingle,
        meta: { snapshotGeneration },
        enabled,
        staleTime: REVIEW_PATH_DIFF_STALE_TIME_MS,
      });
    },
  };
}

function isLoadedReviewDiffEntry(file: GitReviewFileSummary): file is ReviewDiffEntry {
  const candidate = file as Partial<ReviewDiffEntry>;
  return typeof candidate.diff === "string" && typeof candidate.loadStatus === "string";
}

function isReviewPathDiffEligible(file: GitReviewFileSummary): boolean {
  return file.safety.renderable && !isLoadedReviewDiffEntry(file);
}

function isMatchingReviewDiffEntry(
  entry: ReviewDiffEntry | undefined,
  file: GitReviewFileSummary,
): entry is ReviewDiffEntry {
  if (!entry) return false;
  return (
    entry.path === file.path &&
    entry.previousPath === file.previousPath &&
    entry.status === file.status &&
    entry.revision === file.revision
  );
}

function toReviewPathDiffError(error: unknown): Error | null {
  if (error instanceof Error) return error;
  if (error == null) return null;
  return new Error(String(error));
}

export function useReviewPathDiffs(
  input: ReviewPathDiffQueryInput,
): ReadonlyMap<string, ReviewPathDiffState> {
  const { client, commitSha, commonDir, enabled, hideWhitespace, root, snapshot } = input;
  const queries = useMemo(() => createReviewPathQueries(client), [client]);
  const files = useMemo(() => snapshot?.files ?? [], [snapshot]);
  const eligibleFiles = useMemo(() => files.filter(isReviewPathDiffEligible), [files]);
  const trackedFiles = useMemo(
    () => eligibleFiles.filter((file) => file.status !== "untracked"),
    [eligibleFiles],
  );
  const untrackedFiles = useMemo(
    () => eligibleFiles.filter((file) => file.status === "untracked"),
    [eligibleFiles],
  );
  const source = snapshot?.source ?? "unstaged";
  const snapshotGeneration = snapshot?.snapshotGeneration ?? 0;
  const comparison: ReviewComparison = [
    "local",
    commonDir,
    root,
    snapshot?.cwd ?? "",
    source,
    snapshot?.baseRef ?? null,
    source === "commit" ? commitSha : null,
    hideWhitespace,
  ];
  const comparisonKey = hashKey(comparison);
  const [recovery, setRecovery] = useState(() => createStaleRecovery(comparisonKey));
  if (recovery.comparisonKey !== comparisonKey) setRecovery(createStaleRecovery(comparisonKey));
  const staleRecovery = useSyncExternalStore(recovery.subscribe, recovery.getSnapshot);
  const initialQueryEnabled = enabled && snapshot !== null && snapshotGeneration > 0;
  const {
    data: trackedInitialData,
    error: trackedInitialError,
    isFetched: trackedInitialIsFetched,
    isFetching: trackedInitialIsFetching,
  } = useQuery(
    queries.group(
      initialQueryEnabled && trackedFiles.length ? comparison : null,
      "tracked",
      trackedFiles,
      snapshotGeneration,
    ),
  );
  const {
    data: untrackedInitialData,
    error: untrackedInitialError,
    isFetched: untrackedInitialIsFetched,
    isFetching: untrackedInitialIsFetching,
  } = useQuery(
    queries.group(
      initialQueryEnabled && untrackedFiles.length ? comparison : null,
      "untracked",
      untrackedFiles,
      snapshotGeneration,
    ),
  );

  const fallbackFiles = eligibleFiles.filter((file) => {
    if (!initialQueryEnabled) return false;
    const untracked = file.status === "untracked";
    const data = untracked ? untrackedInitialData : trackedInitialData;
    return (
      (untracked ? untrackedInitialIsFetched : trackedInitialIsFetched) &&
      !(untracked ? untrackedInitialIsFetching : trackedInitialIsFetching) &&
      !isMatchingReviewDiffEntry(data?.entries.get(file.path), file)
    );
  });
  const fallbackResults = useQueries({
    queries: fallbackFiles.map((file) => {
      const groupError = file.status === "untracked" ? untrackedInitialError : trackedInitialError;
      const identity = reviewPathIdentityKey(reviewFileIdentity(file));
      const staleGroup =
        groupError instanceof ReviewPathGenerationStale &&
        groupError.generation === snapshotGeneration &&
        groupError.paths.has(identity);
      const stalePath =
        staleRecovery.generation === snapshotGeneration && staleRecovery.paths.has(identity);
      return queries.path(comparison, file, snapshotGeneration, !staleGroup && !stalePath);
    }),
    combine: combineFallbackResults,
  });

  const refreshStaleSnapshot = useEffectEvent(() => input.onStaleSnapshot());
  useEffect(() => {
    if (!initialQueryEnabled) return;
    const errors = [
      trackedInitialError,
      untrackedInitialError,
      ...fallbackResults.map(({ error }) => error),
    ];
    const paths = errors.flatMap((error) =>
      error instanceof ReviewPathGenerationStale && error.generation === snapshotGeneration
        ? [...error.paths]
        : [],
    );
    if (paths.length && recovery.record(paths, snapshotGeneration)) refreshStaleSnapshot();
  }, [
    fallbackResults,
    initialQueryEnabled,
    recovery,
    snapshotGeneration,
    trackedInitialError,
    untrackedInitialError,
  ]);

  return useMemo(() => {
    const byPath = new Map<string, ReviewPathDiffState>();
    const fallbacksByPath = new Map(
      fallbackFiles.map((file, index) => [file.path, fallbackResults[index]] as const),
    );
    for (const file of eligibleFiles) {
      const untracked = file.status === "untracked";
      const initialData = untracked ? untrackedInitialData : trackedInitialData;
      const initialEntry = initialData?.entries.get(file.path);
      if (isMatchingReviewDiffEntry(initialEntry, file)) {
        byPath.set(file.path, {
          data: initialEntry,
          error: null,
          isFetching: false,
        });
        continue;
      }
      const fallback = fallbacksByPath.get(file.path);
      byPath.set(file.path, {
        data: fallback?.data ?? null,
        error: toReviewPathDiffError(
          fallback?.error ?? (untracked ? untrackedInitialError : trackedInitialError),
        ),
        isFetching:
          (untracked ? untrackedInitialIsFetching : trackedInitialIsFetching) ||
          fallback?.isFetching === true,
      });
    }
    return byPath;
  }, [
    eligibleFiles,
    fallbackFiles,
    fallbackResults,
    trackedInitialData,
    trackedInitialError,
    trackedInitialIsFetching,
    untrackedInitialData,
    untrackedInitialError,
    untrackedInitialIsFetching,
  ]);
}

function combineFallbackResults(results: readonly ReviewPathDiffQueryResult[]) {
  return results;
}

function createStaleRecovery(comparisonKey: string) {
  let snapshot: ReviewStaleRecoveryState = { generation: 0, paths: new Set() };
  const listeners = new Set<() => void>();
  return {
    comparisonKey,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    record: (paths: readonly string[], generation: number): boolean => {
      if (generation < snapshot.generation) return false;
      const notify = generation > snapshot.generation;
      const next = new Set(notify ? [] : snapshot.paths);
      for (const path of paths) next.add(path);
      if (!notify && next.size === snapshot.paths.size) return false;
      snapshot = { generation, paths: next };
      for (const listener of listeners) listener();
      return notify;
    },
  };
}
