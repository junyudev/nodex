import * as Effect from "effect/Effect";
import type { CoreModuleClients } from "../../main/core-runtime/CoreModules";
import type { InboxAutoHandle } from "../../shared/inbox";
import { createOperationId } from "../../main/core-runtime/operation-identity";

/** Consent belongs to the reading Member of this Core. */
export const readRoutingConsent = (core: CoreModuleClients) =>
  Effect.gen(function* () {
    const snapshot = yield* core.workspace.read({ kind: "inbox_routing_consent" }, undefined, null);
    if (snapshot.value.kind !== "inbox_routing_consent")
      return yield* Effect.die(new Error("Invalid Inbox consent response"));
    return snapshot.value.auto_handle;
  });

export const writeRoutingConsent = (
  core: CoreModuleClients,
  autoHandle: readonly InboxAutoHandle[],
) =>
  core.workspace.apply(
    {
      operationId: createOperationId("inbox.routing-consent"),
      intent: {
        kind: "set_inbox_routing_consent",
        auto_handle: autoHandle,
      },
    },
    undefined,
    null,
  );
