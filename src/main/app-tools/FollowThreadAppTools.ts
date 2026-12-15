import * as Effect from "effect/Effect";
import { readSources, readSourceProblems } from "../../host/sources/SourceCatalog";
import type { NodexAgentTurnContext } from "../../shared/nodex-agent-authority";
import { followThreadSchema } from "../../shared/nodex-app-tools/work-schema";
import { GitHubSourceAdapter } from "../../host/sources/GitHubSourceAdapter";
import { CoreModules } from "../core-runtime/CoreModules";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { CodexTurnAuthority } from "../codex-application/CodexTurnAuthority";
import { toCoreAgentTurnProvenance } from "../core-client/core-agent-execution-authorization";
import { captureAppToolAuthority, type AppToolCaller } from "./AppToolCaller";
import { make as makeOperation } from "./AppToolOperation";
import type { AppToolInvocation } from "./AppToolInvocationInbox";
import { parseAppToolArguments, toolFailure, toolSuccess } from "./app-tool-result";
export const makeWithCapture = (
  capture: (caller: AppToolCaller) => Effect.Effect<NodexAgentTurnContext | null>,
) =>
  Effect.gen(function* () {
    const core = yield* CoreModules;
    const identity = yield* CoreAuthority;
    const github = yield* GitHubSourceAdapter;
    const admit = yield* makeOperation;
    return Effect.fn("FollowThreadAppTools.execute")(
      function* (input: AppToolInvocation) {
        const parsed = parseAppToolArguments(followThreadSchema, input.arguments);
        if (!parsed.success) return parsed.result;
        const authority = yield* capture(input.caller);
        if (!authority?.runtime) return toolFailure("managed_chat_required");
        const operation = yield* admit(input, authority, identity.identity.profileId, parsed.data);
        if (!operation.success) return operation.result;
        const url = yield* Effect.try({
          try: () => new URL(parsed.data.url),
          catch: () => new Error("Invalid GitHub thread URL"),
        });
        const source = (yield* readSources(core)).find(
          (candidate) =>
            candidate.enabled &&
            candidate.config.host === url.hostname &&
            candidate.config.repositories.some(
              (repo) =>
                repo.enabled &&
                url.pathname.toLowerCase().startsWith(`/${repo.name.toLowerCase()}/`),
            ),
        );
        if (!source)
          return toolFailure(
            "source_unavailable",
            "Enable this repository in Sources before following its thread.",
          );
        let thread = yield* github.verifyThread(source, parsed.data.url);
        if (parsed.data.role === "own_pr" && thread.kind !== "pull_request")
          return toolFailure("invalid_input", "The own_pr role requires a pull request URL.");
        const snapshot = yield* core.workspace.read(
          {
            kind: "sources",
            read: {
              kind: "threads",
              host: thread.host,
              repository_id: thread.repository_id,
              numbers: [thread.number],
              after_id: null,
              limit: 1,
            },
          },
          undefined,
          null,
        );
        if (snapshot.value.kind !== "sources" || snapshot.value.value.kind !== "threads")
          return toolFailure("source_unavailable");
        const current = snapshot.value.value.threads.find((item) => item.id === thread.id);
        if (current)
          thread = {
            ...thread,
            observation_revision: current.observation_revision,
            observations: current.observations,
          };
        if (!input.caller.isActive()) return toolFailure("call_withdrawn");
        const latest = yield* capture(input.caller);
        if (
          !latest ||
          latest.turnId !== authority.turnId ||
          latest.storeEpoch !== authority.storeEpoch
        )
          return toolFailure("authority_unavailable");
        const provenance = toCoreAgentTurnProvenance(identity.identity.profileId, authority);
        yield* core.workspace
          .apply(
            {
              operationId: operation.operationId,
              intent: {
                kind: "agent_command",
                provenance,
                intent: {
                  kind: "source",
                  command: {
                    kind: "follow_thread",
                    source_id: source.id,
                    config_revision: source.revision,
                    thread,
                    role: parsed.data.role,
                  },
                },
              },
            },
            undefined,
            authority.actorProjectId,
          )
          .pipe(Effect.provideService(CoreApplicationAgent, null));
        // Following persists even if repository updates are delayed. A Wait observes the PR directly.
        const scope = `${source.id}:repo:${thread.repository_id}`;
        const warning = yield* readSourceProblems(core, source.id).pipe(
          Effect.map(
            (problems) =>
              problems.find(
                (p) =>
                  p.scope === scope ||
                  p.scope === `${scope}:thread:${thread.number}` ||
                  p.scope === `${source.id}:source`,
              )?.summary,
          ),
          Effect.orElseSucceed(() => "Polling health could not be checked"),
        );
        return toolSuccess({
          following: true,
          url: thread.url,
          ...(warning && {
            warning: `${warning}. Updates may be delayed. Check directly or use wait_for for a pull request.`,
          }),
        });
      },
      Effect.catch(() =>
        Effect.succeed(
          toolFailure(
            "follow_unavailable",
            "The thread could not be verified or this chat has no unambiguous active work Page.",
          ),
        ),
      ),
    );
  });
export const make = Effect.gen(function* () {
  const turns = yield* CodexTurnAuthority;
  return yield* makeWithCapture((caller) => captureAppToolAuthority(caller, turns));
});
