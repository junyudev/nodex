import * as Effect from "effect/Effect";
import type { NodexAgentTurnContext } from "../../shared/nodex-agent-authority";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { inboxRowForAgent, inboxToolError, makeInboxDecisions } from "./InboxDecisionAppTools";
import {
  inboxDecideSchema,
  inboxReadSchema,
  sendToInboxSchema,
} from "../../shared/nodex-app-tools/inbox-schema";
import { CodexTurnAuthority } from "../codex-application/CodexTurnAuthority";
import { toCoreAgentTurnProvenance } from "../core-client/core-agent-execution-authorization";
import { CoreModuleResponseError } from "../core-client/core-client";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { CoreModules } from "../core-runtime/CoreModules";
import { make as makeAppToolOperation } from "./AppToolOperation";
import { captureAppToolAuthority, type AppToolCaller } from "./AppToolCaller";
import type { AppToolInvocation } from "./AppToolInvocationInbox";
import { parseAppToolArguments, toolFailure, toolSuccess } from "./app-tool-result";
import { deriveSessionDispatchIdentity } from "./session-dispatch-identity";

const sendFailure = (error: { readonly cause?: unknown }): string => {
  if (!(error.cause instanceof CoreModuleResponseError)) return "inbox_unavailable";
  const code = error.cause.coreError.code;
  if (code === "resource_exhausted") return "inbox_message_limit";
  if (code === "unauthorized") return "inbox_source_unavailable";
  return "inbox_unavailable";
};

/** Appends with the captured execution provenance; Core owns receipts and source budgets. */
export const makeWithCapture = (
  captureCaller: (caller: AppToolCaller) => Effect.Effect<NodexAgentTurnContext | null>,
) =>
  Effect.gen(function* () {
    const admitOperation = yield* makeAppToolOperation;
    const identity = yield* CoreAuthority;
    const core = yield* CoreModules;

    const decideItem = yield* makeInboxDecisions;

    const read = Effect.fn("InboxAppTools.read")(function* (input: AppToolInvocation) {
      const parsed = parseAppToolArguments(inboxReadSchema, input.arguments);
      if (!parsed.success) return parsed.result;
      const authority = yield* captureCaller(input.caller);
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      if (!authority) return toolFailure("authority_unavailable");
      const { scope, view, limit, cursor } = parsed.data;
      const snapshot = yield* core.workspace
        .read(
          {
            kind: "agent_inbox",
            provenance: toCoreAgentTurnProvenance(identity.identity.profileId, authority),
            read: {
              kind: "window",
              scope:
                scope === "all" || scope === "library"
                  ? { kind: scope }
                  : { kind: "project", project_id: scope },
              filter: view,
              window: { first: limit, after: cursor ?? null },
            },
          },
          undefined,
          null,
        )
        .pipe(Effect.result);
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      if (snapshot._tag === "Failure") {
        const { code, message } = inboxToolError(snapshot.failure);
        return toolFailure(code, message);
      }
      if (snapshot.success.value.kind !== "inbox_window") return toolFailure("inbox_unavailable");
      const {
        items,
        next_cursor,
        authority: { projection_revision },
      } = snapshot.success.value.items;
      return toolSuccess({
        items: items.map(inboxRowForAgent),
        nextCursor: next_cursor ?? null,
        projectionRevision: projection_revision,
      });
    });

    const decide = Effect.fn("InboxAppTools.decide")(function* (input: AppToolInvocation) {
      const parsed = parseAppToolArguments(inboxDecideSchema, input.arguments);
      if (!parsed.success) return parsed.result;
      const authority = yield* captureCaller(input.caller);
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      if (!authority) return toolFailure("authority_unavailable");
      const operation = yield* admitOperation(
        input,
        authority,
        identity.identity.profileId,
        parsed.data,
      );
      if (!operation.success) return operation.result;

      const provenance = toCoreAgentTurnProvenance(identity.identity.profileId, authority);
      const results = yield* Effect.forEach(parsed.data.decisions, (item, index) =>
        Effect.gen(function* () {
          if (!input.caller.isActive())
            return { pageId: item.pageId, ok: false as const, error: { code: "call_withdrawn" } };
          return yield* decideItem(item, index, operation, provenance).pipe(
            Effect.provideService(CoreApplicationAgent, provenance),
          );
        }),
      );
      return toolSuccess({ operationId: operation.operationId, results });
    });

    return Effect.fn("InboxAppTools.execute")(function* (input: AppToolInvocation) {
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      if (input.name === "inbox_read") return yield* read(input);
      if (input.name === "inbox_decide") return yield* decide(input);
      const parsed = parseAppToolArguments(sendToInboxSchema, input.arguments);
      if (!parsed.success) return parsed.result;
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      const authority = yield* captureCaller(input.caller);
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      if (!authority) return toolFailure("authority_unavailable");
      const operation = yield* admitOperation(
        input,
        authority,
        identity.identity.profileId,
        parsed.data,
      );
      if (!operation.success) return operation.result;
      const { operationId, acceptedAtMs } = operation;
      const pageId = deriveSessionDispatchIdentity(operationId, "inbox-page", acceptedAtMs);
      const provenance = toCoreAgentTurnProvenance(identity.identity.profileId, authority);
      const sent = yield* core.workspace
        .apply(
          {
            operationId,
            intent: {
              kind: "agent_command",
              provenance,
              intent: {
                kind: "send_inbox_message",
                page_id: pageId,
                document_id: deriveSessionDispatchIdentity(
                  operationId,
                  "inbox-document",
                  acceptedAtMs,
                ),
                body: parsed.data.body,
                title: parsed.data.title,
              },
            },
          },
          undefined,
          provenance.authority.actor_project_id,
        )
        .pipe(
          Effect.map((applied) => ({ ok: true as const, replay: applied.receipt.duplicate })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, code: sendFailure(error) })),
        );
      if (!sent.ok) return toolFailure(sent.code, undefined, { operationId });
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      return toolSuccess({ operationId, pageId, ...(sent.replay ? { replay: true } : {}) });
    });
  });

export const make = Effect.gen(function* () {
  const turns = yield* CodexTurnAuthority;
  return yield* makeWithCapture((caller) => captureAppToolAuthority(caller, turns));
});
