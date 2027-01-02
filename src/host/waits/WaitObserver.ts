import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type { components } from "@nodex/core-protocol";
import { GitHubApi } from "@nodex/agent-runtime/github-source";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { GitHubAccount } from "../github/GitHubAccount";
import { readSources } from "../sources/SourceCatalog";
import {
  pullRequestSnapshot,
  pullRequestWaitQuery,
  pullRequestWaitResponse,
  readPullRequestWait,
  type PullRequestWaitResponse,
  type WaitReading,
} from "./pull-request-wait";

type Model = components["schemas"];
export type WaitCondition = Model["WaitCondition"];
export type WaitPullRequest = Model["WaitPullRequest"];

/** One reading in the shape Core records. */
export const observationOf = (reading: WaitReading, now: number): Model["WaitObservation"] => ({
  observed_at_ms: now,
  summary: reading.summary,
  ...(reading.failed ? { failed: true } : {}),
});

const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const MAX_STATUS_PAGES = 5;

/** Why Nodex could not look, in words an Agent and a person can act on. */
function describeFailure(error: unknown): string {
  if (typeof error !== "object" || error === null || !("_tag" in error))
    return "The check could not be completed.";
  switch (error._tag) {
    case "GitHubCredentialUnavailableError":
    case "GitHubApiAuthenticationError":
    case "GitHubAccountVerificationError":
      return "GitHub sign-in is unavailable. Reconnect GitHub in Settings.";
    case "GitHubApiRateLimitError":
      return "GitHub's rate limit is exhausted for now.";
    case "GitHubApiNotFoundError":
      return "GitHub no longer shows this pull request to the connected account.";
    case "WaitSourceUnavailable":
      return "The GitHub connection for this repository was removed or disabled.";
    case "WaitResponseInvalid":
      return "GitHub answered in a form Nodex could not read.";
    default:
      return "GitHub could not be reached.";
  }
}

class WaitResponseInvalid extends Schema.TaggedError<WaitResponseInvalid>()(
  "WaitResponseInvalid",
  {},
) {}

class WaitSourceUnavailable extends Schema.TaggedError<WaitSourceUnavailable>()(
  "WaitSourceUnavailable",
  {},
) {}

/**
 * Observes a Wait's condition as it stands right now. Every condition is read directly, so a Wait
 * never depends on repository polling having seen a change.
 */
export class WaitObserver extends Context.Service<
  WaitObserver,
  {
    readonly observe: (condition: WaitCondition, startedAtMs: number) => Effect.Effect<WaitReading>;
  }
>()("nodex/host/WaitObserver") {}

export const make = Effect.gen(function* () {
  const api = yield* GitHubApi;
  const accounts = yield* GitHubAccount;
  const core = yield* CoreModules;

  const readPullRequest = Effect.fn("WaitObserver.readPullRequest")(function* (
    pull: WaitPullRequest,
  ) {
    const source = (yield* readSources(core)).find(
      (candidate) =>
        candidate.id === pull.source_id &&
        candidate.enabled &&
        candidate.config.repositories.some(
          (repository) => repository.enabled && repository.id === pull.repository_id,
        ),
    );
    if (!source) return yield* new WaitSourceUnavailable();
    const account = yield* accounts.verify(
      source.config.host,
      source.config.account_login,
      source.config.account_id,
    );
    const [owner, repo] = pull.repository.split("/");
    const pages: PullRequestWaitResponse[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_STATUS_PAGES; page++) {
      const body: string = yield* account.use(
        api.graphql({
          host: source.config.host,
          operation: "wait.pull_request",
          query: pullRequestWaitQuery,
          variables: { owner, repo, number: pull.number, after },
          maxResponseBytes: 1024 * 1024,
          // A Wait is a promise to a chat; it may spend reserve, but honors known pauses.
          allowReserve: true,
          allowPaused: false,
        }),
      );
      const parsed: PullRequestWaitResponse = yield* Effect.try({
        try: (): PullRequestWaitResponse => pullRequestWaitResponse.parse(parseJson(body)),
        catch: () => new WaitResponseInvalid(),
      });
      pages.push(parsed);
      const contexts =
        parsed.data.repository?.pullRequest?.commits.nodes.at(-1)?.commit.statusCheckRollup
          ?.contexts;
      if (!contexts?.pageInfo.hasNextPage) break;
      if (!contexts.pageInfo.endCursor || page + 1 === MAX_STATUS_PAGES)
        return yield* new WaitResponseInvalid();
      after = contexts.pageInfo.endCursor;
    }
    const snapshot = pullRequestSnapshot(pages);
    if (!snapshot) return yield* new WaitResponseInvalid();
    return snapshot;
  });

  const observe = Effect.fn("WaitObserver.observe")(function* (
    condition: WaitCondition,
    startedAtMs: number,
  ) {
    switch (condition.kind) {
      case "checks":
      case "review":
      case "merge":
        return yield* readPullRequest(condition.pull_request).pipe(
          Effect.map((snapshot) => readPullRequestWait(condition.kind, snapshot, startedAtMs)),
          // Asking makes GitHub work out whether the pull request conflicts; the answer follows.
          Effect.repeat({
            times: 2,
            schedule: Schedule.spaced("2 seconds"),
            while: (reading) => reading.provisional === true,
          }),
          Effect.catch((error: unknown) =>
            Effect.succeed<WaitReading>({
              probe: { kind: "failed", error: describeFailure(error) },
              summary: describeFailure(error),
            }),
          ),
        );
      case "time":
        // The deadline is the time itself; Core ends the Wait when the Host reports it due.
        return { probe: { kind: "pending" }, summary: "Scheduled" } satisfies WaitReading;
    }
  });
  return { observe };
});

export const live = Layer.effect(WaitObserver, make);
