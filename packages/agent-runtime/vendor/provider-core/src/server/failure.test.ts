import { assert, it } from "@effect/vitest";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  makeProviderFailure,
  makeProviderFailureTurnItem,
  MAX_PROVIDER_FAILURE_CODE_LENGTH,
  MAX_PROVIDER_FAILURE_MESSAGE_LENGTH,
} from "./failure.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";

it("redacts credentials and URL secrets from provider failures", () => {
  const failure = makeProviderFailure({
    message:
      'request failed: Authorization: Bearer bearer-secret https://user:pass@example.test/path?access_token=url-secret#fragment {"token":"json-secret"} api_key=key-secret sk-abcdefghijklmnop',
    code: "provider_rejected",
    class: "provider_error",
  });

  assert.equal(failure.class, "provider_error");
  assert.equal(failure.code, "provider_rejected");
  assert.include(failure.message, "[REDACTED]");
  assert.include(failure.message, "https://example.test/path");
  assert.notInclude(failure.message, "bearer-secret");
  assert.notInclude(failure.message, "user:pass");
  assert.notInclude(failure.message, "url-secret");
  assert.notInclude(failure.message, "json-secret");
  assert.notInclude(failure.message, "key-secret");
  assert.notInclude(failure.message, "sk-abcdefghijklmnop");
});

it("replaces unsafe control characters without stripping whitespace", () => {
  const failure = makeProviderFailure({ message: "before\u0000\u0007\t\nafter\u007f" });

  assert.equal(failure.message, "before  \t\nafter");
});

it("bounds provider-controlled failure strings", () => {
  const failure = makeProviderFailure({
    message: "m".repeat(MAX_PROVIDER_FAILURE_MESSAGE_LENGTH + 500),
    code: "c".repeat(MAX_PROVIDER_FAILURE_CODE_LENGTH + 50),
  });

  assert.equal(failure.message.length, MAX_PROVIDER_FAILURE_MESSAGE_LENGTH);
  assert.equal(failure.code?.length, MAX_PROVIDER_FAILURE_CODE_LENGTH);
  assert.match(failure.message, /…$/u);
  assert.match(failure.code ?? "", /…$/u);
});

it("does not split a surrogate pair at the truncation boundary", () => {
  const failure = makeProviderFailure({
    message: `${"a".repeat(MAX_PROVIDER_FAILURE_MESSAGE_LENGTH - 2)}🚀tail`,
  });

  assert.equal(failure.message.length, MAX_PROVIDER_FAILURE_MESSAGE_LENGTH - 1);
  assert.equal(failure.message.at(-1), "…");
  assert.notMatch(failure.message.slice(0, -1), /[\uD800-\uDBFF]$/u);
});

it("does not expose arbitrary cause messages and preserves explicit messages", () => {
  const cause = new Error("Adapter failed", {
    cause: new Error("Session expired. Sign in again."),
  });
  for (const value of [
    cause,
    Cause.fail(cause),
    "Session expired. Sign in again.",
    { message: "Session expired. Sign in again." },
  ]) {
    assert.equal(makeProviderFailure({ cause: value }).message, "Provider turn failed.");
    assert.equal(
      makeProviderFailure({ cause: value, message: "Provider connection closed." }).message,
      "Provider connection closed.",
    );
  }
});

it("preserves actionable handoff errors wrapped by turn startup", () => {
  const cause = new ProviderAdapter.ProviderAdapterTurnStartError({
    driver: ProviderDriverKind.make("codex"),
    threadId: ThreadId.make("thread:handoff-error"),
    providerThreadId: ProviderThreadId.make("provider-thread:handoff-error"),
    runId: RunId.make("run:handoff-error"),
    cause: { _tag: "ContextHandoffDeliveryUncertainError" },
  });
  const failure = makeProviderFailure({ cause: Cause.fail(cause) });
  assert.equal(failure.code, "context_handoff_delivery_uncertain");
  assert.include(failure.message, "could not confirm whether the conversation history reached");
});

it("does not expose defect text nested inside a known error category", () => {
  const failure = makeProviderFailure({
    cause: {
      _tag: "ProviderAdapterEventStreamError",
      cause: new Error(
        `Session rejected: Bearer nested-secret https://user:pass@example.test/path?token=secret ${"x".repeat(5000)}`,
      ),
    },
  });
  assert.equal(failure.message, "The Agent's event stream closed before this reply finished.");
  // Nodex observed this loss itself, so the failure names it for recovery.
  assert.equal(failure.code, "provider_event_stream_lost");
  assert.notInclude(failure.message, "Session rejected:");
  assert.notInclude(failure.message, "nested-secret");
  assert.notInclude(failure.message, "user:pass");
  assert.notInclude(failure.message, "token=secret");
  assert.isBelow(failure.message.length, MAX_PROVIDER_FAILURE_MESSAGE_LENGTH);
});

it("handles cyclic causes and throwing accessors", () => {
  const cyclic: { message: string; cause?: unknown } = {
    message: "Provider disconnected. Retry the turn.",
  };
  cyclic.cause = cyclic;
  assert.equal(makeProviderFailure({ cause: cyclic }).message, "Provider turn failed.");
  assert.equal(
    makeProviderFailure({
      cause: {
        get message() {
          throw new Error("unreadable");
        },
        get cause() {
          throw new Error("unreadable");
        },
      },
    }).message,
    "Provider turn failed.",
  );
});

it("falls back when inspecting a provider cause throws", () => {
  const cause = new Proxy(
    {},
    {
      has() {
        throw new Error("unreadable provider cause");
      },
    },
  );
  assert.equal(makeProviderFailure({ cause }).message, "Provider turn failed.");
});

it("does not serialize arbitrary provider causes", () => {
  const failure = makeProviderFailure({
    cause: {
      payload: { authorization: "Bearer nested-secret" },
      stack: "private provider stack",
    },
    class: "transport_error",
  });

  assert.deepEqual(failure, {
    class: "transport_error",
    message: "Provider turn failed.",
    code: null,
    retryable: null,
  });
});

it.effect("keys terminal failure items by provider turn across retries and fallback paths", () =>
  Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const driver = ProviderDriverKind.make("codex");
    const runId = RunId.make("run:provider-failure-id");
    const base = {
      idAllocator,
      driver,
      threadId: ThreadId.make("thread:provider-failure-id"),
      runId,
      nodeId: NodeId.make("node:provider-failure-id"),
      providerThreadId: ProviderThreadId.make("provider-thread:provider-failure-id"),
      itemOrdinal: 101,
      failure: makeProviderFailure({ message: "Provider failed" }),
      occurredAt: DateTime.makeUnsafe("2026-06-22T12:00:00.000Z"),
    } as const;
    const firstTurnId = ProviderTurnId.make("provider-turn:provider-failure-id:first");
    const secondTurnId = ProviderTurnId.make("provider-turn:provider-failure-id:second");

    const firstAttempt = makeProviderFailureTurnItem({
      ...base,
      providerTurnId: firstTurnId,
    });
    const retriedAttempt = makeProviderFailureTurnItem({
      ...base,
      providerTurnId: secondTurnId,
    });
    const ingestorFallback = makeProviderFailureTurnItem({
      ...base,
      runId: null,
      nodeId: null,
      providerTurnId: firstTurnId,
    });

    assert.notEqual(firstAttempt.id, retriedAttempt.id);
    assert.equal(firstAttempt.id, ingestorFallback.id);
    assert.equal(firstAttempt.ordinal, 101);
  }).pipe(Effect.provide(IdAllocator.layer)),
);

it("stores a bounded redacted diagnostic with tagged SQL error causes", () => {
  const failure = makeProviderFailure({
    cause: Cause.fail({
      _tag: "SqlError",
      message: "Database reader query was interrupted",
      cause: new Error(
        "reader failed: token=private-value https://user:pass@example.com?token=secret",
      ),
    }),
    message: "Nodex could not observe the turn.",
  });
  assert.include(failure.diagnostic!, "SqlError: Database reader query was interrupted");
  assert.include(failure.diagnostic!, "Error: reader failed");
  assert.notInclude(failure.diagnostic!, "private-value");
  assert.notInclude(failure.diagnostic!, "user:pass");
  assert.notInclude(failure.diagnostic!, "token=secret");
  assert.equal(
    makeProviderFailure({ cause: new Error("x".repeat(3000)) }).diagnostic!.length,
    2000,
  );
});

it("omits diagnostics that repeat the failure message after redaction", () => {
  const message = "Request rejected: token=private-value";
  for (const cause of [
    message,
    new Error(message),
    Cause.fail({ _tag: "AcpRequestError", message }),
    new Error(message, { cause: new Error(message) }),
  ]) {
    assert.isUndefined(makeProviderFailure({ cause, message }).diagnostic);
  }
  const failure = makeProviderFailure({
    message,
    cause: new Error(message, { cause: new Error("Upstream returned HTTP 502") }),
  });
  assert.equal(failure.diagnostic, "Error: Upstream returned HTTP 502");
});


it("retains validated HTTP throttling evidence without treating it as usage exhaustion", () => {
  const failure = makeProviderFailure({ class: "provider_error", code: "rateLimitExceeded",
    httpStatusCode: 429, retryAfterMs: 1_500, resetAt: "2030-01-01T01:00:00Z" });
  assert.equal(failure.httpStatusCode, 429); assert.equal(failure.retryAfterMs, 1_500);
  assert.equal(failure.resetAt, "2030-01-01T01:00:00.000Z");
  for (const invalid of [NaN, Infinity, -1, 1.5]) {
    const rejected = makeProviderFailure({ httpStatusCode: invalid, retryAfterMs: invalid, resetAt: "invalid" });
    assert.isUndefined(rejected.httpStatusCode); assert.isUndefined(rejected.retryAfterMs); assert.isUndefined(rejected.resetAt);
  }
  assert.isUndefined(makeProviderFailure({ httpStatusCode: 600 }).httpStatusCode);
});

it("names Nodex-observed losses so automatic recovery can recognize them", () => {
  const exited = makeProviderFailure({
    message: "The Agent couldn't start this reply.",
    cause: Cause.fail(
      new ProviderAdapter.ProviderAdapterTurnStartError({
        driver: ProviderDriverKind.make("codex"),
        threadId: ThreadId.make("thread:exit-during-start"),
        providerThreadId: ProviderThreadId.make("provider-thread:exit-during-start"),
        runId: RunId.make("run:exit-during-start"),
        cause: { _tag: "CodexAppServerProcessExitedError", code: 0 },
      }),
    ),
  });
  // The innermost known category names the cause; the caller's message still leads.
  assert.equal(exited.code, "provider_process_exited");
  assert.equal(exited.message, "The Agent couldn't start this reply.");

  const uncertain = makeProviderFailure({ cause: { _tag: "ContextHandoffDeliveryUncertainError" } });
  assert.equal(uncertain.code, "context_handoff_delivery_uncertain");
});

it("keeps actionable setup refusals through provider session wrappers", () => {
  const setup = new ProviderSetupError({ instanceId: ProviderInstanceId.make("google-work"), operation: "runtime", detail: "Update Antigravity to >=1.5.12 <2, then retry." });
  const wrapper = new Error("Cannot open provider session", { cause: new Error("Transport failed", { cause: setup }) });
  assert.equal(makeProviderFailure({ cause: wrapper }).message, setup.message);
  assert.equal(makeProviderFailure({ cause: { _tag: "AcpRequestError", code: -32000, message: "private provider text" } }).message, "Sign in to this Agent in Settings → Agents, then send your message again.");
  assert.notInclude(makeProviderFailure({ cause: { _tag: "AcpRequestError", code: -32603, message: "private provider text" } }).message, "private provider text");
});

it("redacts bare Google API keys from provider failure text", () => {
  const token = "AIza" + "Z".repeat(34) + "_";
  const failure = makeProviderFailure({ message: `Agent returned ${token}` });
  assert.equal(failure.message, "Agent returned [REDACTED]");
  assert.notInclude(JSON.stringify(failure), token);
});
