import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { components } from "@nodex/core-protocol";
import type { NodexAgentTurnContext } from "../../shared/nodex-agent-authority";
import {
  cancelWaitSchema,
  waitForSchema,
  type WaitForInput,
} from "../../shared/nodex-app-tools/wait-schema";
import { readSources } from "../../host/sources/SourceCatalog";
import { WaitObserver } from "../../host/waits/WaitObserver";
import { CoreModules } from "../core-runtime/CoreModules";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { CodexTurnAuthority } from "../codex-application/CodexTurnAuthority";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";
import { scriptWaitFolder } from "../../host/waits/ScriptWaits";
import { toCoreAgentTurnProvenance } from "../core-client/core-agent-execution-authorization";
import { captureAppToolAuthority, type AppToolCaller } from "./AppToolCaller";
import { make as makeOperation } from "./AppToolOperation";
import type { AppToolInvocation } from "./AppToolInvocationInbox";
import { parseAppToolArguments, toolFailure, toolSuccess } from "./app-tool-result";
import { deriveSessionDispatchIdentity } from "./session-dispatch-identity";

type Model = components["schemas"];
type WaitCondition = Model["WaitCondition"];

const MINUTE = 60_000;
/** A settled CI result older than this needs no Wait: it is not going to change by itself. */
const SETTLED_RESULT_AGE_MS = 60_000;
const DEFAULT_MINUTES = { checks: 120, review: 1440, merge: 10080, script: 60 } as const;

const PULL_REQUEST_PATH = /^\/([^/]+)\/([^/]+)\/pull\/([1-9][0-9]*)\/?$/;

/** What an Agent reads back about a Wait; people read it composed in their own language. */
function waitSentence(condition: WaitCondition, label: string) {
  switch (condition.kind) {
    case "checks":
      return `CI on ${label}`;
    case "review":
      return `a review on ${label}`;
    case "merge":
      return `${label} to merge`;
    case "time":
      return `until ${label}`;
    case "script":
      return label;
  }
}

type Resolved =
  | {
      readonly ok: true;
      readonly condition: WaitCondition;
      readonly label: string;
      readonly minutes: number;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

export const makeWithCapture = (
  capture: (caller: AppToolCaller) => Effect.Effect<NodexAgentTurnContext | null>,
) =>
  Effect.gen(function* () {
    const core = yield* CoreModules;
    const identity = yield* CoreAuthority;
    const observer = yield* WaitObserver;
    const runtime = yield* AgentRuntimeApplication;
    const admit = yield* makeOperation;

    const resolve = Effect.fn("WaitAppTools.resolve")(function* (
      input: WaitForInput,
      sessionId: string,
      now: number,
    ) {
      if ("pullRequest" in input) {
        const url = URL.canParse(input.pullRequest.url) ? new URL(input.pullRequest.url) : null;
        const match = url ? PULL_REQUEST_PATH.exec(url.pathname) : null;
        if (!url || !match || url.protocol !== "https:")
          return {
            ok: false,
            code: "invalid_input",
            message:
              "Give a GitHub pull request URL, such as https://github.com/owner/repo/pull/12.",
          } satisfies Resolved;
        const name = `${match[1]}/${match[2]}`.toLowerCase();
        const sources = yield* readSources(core);
        const source = sources.find(
          (candidate) =>
            candidate.enabled &&
            candidate.config.host === url.hostname &&
            candidate.config.repositories.some(
              (repository) => repository.enabled && repository.name.toLowerCase() === name,
            ),
        );
        const repository = source?.config.repositories.find(
          (candidate) => candidate.enabled && candidate.name.toLowerCase() === name,
        );
        if (!source || !repository)
          return {
            ok: false,
            code: "source_unavailable",
            message: `Nodex can watch ${name} once GitHub is connected and ${name} is enabled in Settings → GitHub. Check it yourself meanwhile.`,
          } satisfies Resolved;
        const until = input.pullRequest.until ?? "checks";
        const number = Number(match[3]);
        return {
          ok: true,
          condition: {
            kind: until,
            pull_request: {
              source_id: source.id,
              host: source.config.host,
              repository: repository.name,
              repository_id: repository.id,
              number,
              url: `https://${source.config.host}/${repository.name}/pull/${number}`,
            },
          },
          // A Wait's label is its subject; each surface phrases the condition in its own words.
          label: `PR #${number}`,
          minutes: input.withinMinutes ?? DEFAULT_MINUTES[until],
        } satisfies Resolved;
      }
      if ("at" in input) {
        const at = Date.parse(input.at);
        if (!(at >= now + MINUTE) || at > now + 7 * 24 * 60 * MINUTE)
          return {
            ok: false,
            code: "invalid_input",
            message: "Choose a time at least a minute away and within a week.",
          } satisfies Resolved;
        return {
          ok: true,
          condition: { kind: "time", at_ms: at },
          label: new Date(at).toISOString(),
          minutes: (at - now) / MINUTE,
        } satisfies Resolved;
      }
      // Scripts run unattended, outside the Agent's own sandbox: only where the person already
      // lets this chat run commands without one.
      const folder = yield* scriptWaitFolder(runtime, sessionId);
      if (!folder)
        return {
          ok: false,
          code: "full_access_required",
          message: "Script waits need Full access and a folder on this Host.",
        } satisfies Resolved;
      return {
        ok: true,
        condition: {
          kind: "script",
          command: input.script.command,
          interval_ms: (input.script.everySeconds ?? 60) * 1000,
          working_directory: folder,
        },
        label: input.script.label.trim(),
        minutes: input.withinMinutes ?? DEFAULT_MINUTES.script,
      } satisfies Resolved;
    });

    const waitFor = Effect.fn("WaitAppTools.waitFor")(
      function* (input: AppToolInvocation) {
        const parsed = parseAppToolArguments(waitForSchema, input.arguments);
        if (!parsed.success) return parsed.result;
        const authority = yield* capture(input.caller);
        if (!authority?.runtime) return toolFailure("chat_required");
        const operation = yield* admit(input, authority, identity.identity.profileId, parsed.data);
        if (!operation.success) return operation.result;
        const now = yield* Clock.currentTimeMillis;
        const resolved = yield* resolve(parsed.data, authority.runtime.sessionId, now);
        if (!resolved.ok) return toolFailure(resolved.code, resolved.message);
        // Honest acceptance: look once now. A Wait Nodex cannot watch is refused with the reason.
        const reading = yield* observer.observe(resolved.condition, now);
        if (reading.probe.kind === "failed")
          return toolFailure(
            "wait_unavailable",
            `Nodex cannot watch ${waitSentence(resolved.condition, resolved.label)} right now: ${reading.probe.error} Check it yourself.`,
          );
        if (
          reading.probe.kind === "settled" &&
          (resolved.condition.kind !== "checks" ||
            (reading.settledAtMs != null && now - reading.settledAtMs >= SETTLED_RESULT_AGE_MS))
        )
          return toolSuccess({ waiting: false, untrustedResult: reading.probe.report });
        if (!input.caller.isActive()) return toolFailure("call_withdrawn");
        const latest = yield* capture(input.caller);
        if (
          !latest ||
          latest.turnId !== authority.turnId ||
          latest.storeEpoch !== authority.storeEpoch
        )
          return toolFailure("authority_unavailable");
        const waitId = deriveSessionDispatchIdentity(
          operation.operationId,
          "wait",
          operation.acceptedAtMs,
        );
        const deadline =
          resolved.condition.kind === "time"
            ? resolved.condition.at_ms
            : (yield* Clock.currentTimeMillis) + resolved.minutes * MINUTE;
        const result = yield* core.workspace
          .apply(
            {
              operationId: operation.operationId,
              intent: {
                kind: "agent_command",
                provenance: toCoreAgentTurnProvenance(identity.identity.profileId, authority),
                intent: {
                  kind: "wait",
                  command: {
                    kind: "create",
                    wait_id: waitId,
                    condition: resolved.condition,
                    label: resolved.label,
                    deadline_at_ms: deadline,
                    observation: { observed_at_ms: now, summary: reading.summary },
                  },
                },
              },
            },
            undefined,
            authority.actorProjectId,
          )
          .pipe(Effect.provideService(CoreApplicationAgent, null));
        const created = result.outcome.wait ?? null;
        if (!created) return toolFailure("wait_unavailable", "Nodex did not confirm the wait.");
        return toolSuccess({
          waiting: true,
          waitId: created.id,
          for: waitSentence(resolved.condition, resolved.label),
          until: new Date(created.deadline_at_ms).toISOString(),
          ...(reading.summary ? { now: reading.summary } : {}),
          next: "End your turn. Nodex wakes this chat once with the result, at the deadline, or if it can no longer watch it.",
        });
      },
      Effect.catch(() =>
        Effect.succeed(toolFailure("wait_unavailable", "The wait could not be saved. Try again.")),
      ),
    );

    const cancelWait = Effect.fn("WaitAppTools.cancelWait")(
      function* (input: AppToolInvocation) {
        const parsed = parseAppToolArguments(cancelWaitSchema, input.arguments);
        if (!parsed.success) return parsed.result;
        const authority = yield* capture(input.caller);
        if (!authority?.runtime) return toolFailure("chat_required");
        const operation = yield* admit(input, authority, identity.identity.profileId, parsed.data);
        if (!operation.success) return operation.result;
        yield* core.workspace
          .apply(
            {
              operationId: operation.operationId,
              intent: {
                kind: "agent_command",
                provenance: toCoreAgentTurnProvenance(identity.identity.profileId, authority),
                intent: {
                  kind: "wait",
                  command: {
                    kind: "cancel",
                    wait_id: parsed.data.waitId,
                    reason: "The Agent stopped waiting",
                  },
                },
              },
            },
            undefined,
            authority.actorProjectId,
          )
          .pipe(Effect.provideService(CoreApplicationAgent, null));
        return toolSuccess({ canceled: true });
      },
      Effect.catch(() =>
        Effect.succeed(
          toolFailure(
            "wait_unavailable",
            "That wait is not one of this chat's waits, or it already ended.",
          ),
        ),
      ),
    );

    return (input: AppToolInvocation) =>
      input.name === "cancel_wait" ? cancelWait(input) : waitFor(input);
  });

export const make = Effect.gen(function* () {
  const turns = yield* CodexTurnAuthority;
  return yield* makeWithCapture((caller) => captureAppToolAuthority(caller, turns));
});
