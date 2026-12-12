import { InboxApplication } from "../../host/inbox-application/InboxApplication";
import { WorkApplication } from "../../host/work-application/WorkApplication";
import { createAppToolAdmissionFixture } from "./app-tool-operation.test-fixtures";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { NodexAgentTurnContext } from "../../shared/nodex-agent-authority";
import { CodexTurnAuthority } from "../codex-application/CodexTurnAuthority";
import { CoreModuleResponseError } from "../core-client/core-client";
import type { ProjectWorkspaceApplyInput, ProjectWorkspaceRead } from "../core-client/types";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { CoreModules } from "../core-runtime/CoreModules";
import { coreRuntimeError } from "../core-runtime/CoreRuntimeError";
import type { AppToolInvocation } from "./AppToolInvocationInbox";
import { make, makeWithCapture } from "./InboxAppTools";

const authority: NodexAgentTurnContext = {
  threadId: "caller",
  turnId: "turn",
  rootThreadId: "caller",
  actorProjectId: "project",
  libraryId: "library",
  storeEpoch: "epoch",
  admittedAtMs: Date.now(),
};
const input: AppToolInvocation = {
  name: "send_to_inbox",
  arguments: {
    title: "Label the Settings buttons",
    body: "Settings buttons need accessible labels",
  },
  caller: {
    threadId: "caller",
    turnId: "turn",
    callId: "call",
    hostId: "local",
    generation: 1,
    isActive: () => true,
  },
};

const setup = (options: { rejectWith?: string } = {}) => {
  const applied: ProjectWorkspaceApplyInput[] = [];
  const seen = new Set<string>();
  return {
    applied,
    execute: make.pipe(
      Effect.provideService(InboxApplication, {} as never),
      Effect.provideService(WorkApplication, {} as never),
      Effect.provideService(CoreAuthority, { identity: { profileId: "profile" } } as never),
      Effect.provideService(CodexTurnAuthority, {
        capture: () => Effect.succeed(authority),
      } as never),
      Effect.provideService(CoreModules, {
        workspace: {
          admitToolOperation: createAppToolAdmissionFixture().admitToolOperation,
          apply: (command: ProjectWorkspaceApplyInput) =>
            Effect.gen(function* () {
              applied.push(command);
              if (options.rejectWith)
                return yield* coreRuntimeError({
                  operation: "workspace.apply",
                  reason: "operation",
                  retryable: false,
                  cause: new CoreModuleResponseError({
                    code: options.rejectWith,
                    message: options.rejectWith,
                    retryable: false,
                  } as never),
                });
              const duplicate = seen.has(command.operationId);
              seen.add(command.operationId);
              return { status: "committed", receipt: { duplicate } };
            }),
        },
      } as never),
    ),
  };
};

it.effect("drops one message under the calling Turn and replays it without a second entry", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const execute = yield* fixture.execute;
    const first = yield* execute(input);
    const replay = yield* execute(input);
    assert.isUndefined(first.isError);
    assert.strictEqual(fixture.applied.length, 2);
    const [sent, again] = fixture.applied;
    assert.deepInclude(sent!.intent, { kind: "agent_command" });
    const intent = sent!.intent.kind === "agent_command" ? sent!.intent : null;
    assert.strictEqual(intent?.provenance.authority.turn_id, "turn");
    assert.deepInclude(intent?.intent, {
      kind: "send_inbox_message",
      title: "Label the Settings buttons",
      body: "Settings buttons need accessible labels",
    });
    // The same call derives the same operation and Page, so Core sees an idempotent replay.
    assert.deepEqual(again, sent);
    assert.include(replay.structuredContent, { replay: true });
  }),
);

it.effect("rejects a message without a headline before writing to the Inbox", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const execute = yield* fixture.execute;
    const result = yield* execute({ ...input, arguments: { body: "Check the labels" } });
    assert.isTrue(result.isError);
    assert.nestedPropertyVal(result.structuredContent, "error.code", "invalid_arguments");
    assert.isEmpty(fixture.applied);
  }),
);

it.effect("withdraws a call cancelled while its source is captured", () =>
  Effect.gen(function* () {
    let active = true;
    let writes = 0;
    const execute = yield* makeWithCapture(() =>
      Effect.sync(() => {
        active = false;
        return authority;
      }),
    ).pipe(
      Effect.provideService(InboxApplication, {} as never),
      Effect.provideService(WorkApplication, {} as never),
      Effect.provideService(CoreAuthority, { identity: { profileId: "profile" } } as never),
      Effect.provideService(CoreModules, {
        workspace: {
          admitToolOperation: createAppToolAdmissionFixture().admitToolOperation,
          apply: () =>
            Effect.sync(() => {
              writes++;
              return {};
            }),
        },
      } as never),
    );
    const result = yield* execute({
      ...input,
      caller: { ...input.caller, isActive: () => active },
    });
    assert.deepEqual(result.structuredContent, { error: { code: "call_withdrawn" } });
    assert.strictEqual(writes, 0);
  }),
);

it.effect("reports the captured source's message cap as its own failure", () =>
  Effect.gen(function* () {
    const fixture = setup({ rejectWith: "resource_exhausted" });
    const result = yield* (yield* fixture.execute)(input);
    assert.isTrue(result.isError);
    assert.strictEqual(
      (result.structuredContent as { error: { code: string } }).error.code,
      "inbox_message_limit",
    );
  }),
);

it.effect("keeps decisions independent and replays a committed decision after its row leaves", () =>
  Effect.gen(function* () {
    const receipts = new Map<string, object>();
    const outcome = {
      affected_session_ids: [],
      inbox_undo_token: "undo",
    };
    const execute = yield* makeWithCapture(() => Effect.succeed(authority)).pipe(
      Effect.provideService(CoreAuthority, { identity: { profileId: "profile" } } as never),
      Effect.provideService(WorkApplication, {} as never),
      Effect.provideService(InboxApplication, {
        markDone: (_args: unknown, operationId: string) =>
          Effect.gen(function* () {
            assert.strictEqual((yield* CoreApplicationAgent)?.authority.turn_id, "turn");
            receipts.set(operationId, outcome);
            return { apply: { outcome, receipt: { duplicate: false } } };
          }),
      } as never),
      Effect.provideService(CoreModules, {
        workspace: {
          read: (read: ProjectWorkspaceRead) =>
            Effect.sync(() => {
              if (read.kind === "agent_inbox" && read.read.kind === "decision_receipt")
                return {
                  value: {
                    kind: "inbox_decision_receipt",
                    value: receipts.get(read.read.operation_id),
                  },
                };
              if (read.kind === "inbox_entry")
                return {
                  store_epoch: "epoch",
                  value: {
                    kind: "inbox_entry",
                    item:
                      read.page_id === "message" && !receipts.size ? { row_kind: "intake" } : null,
                  },
                };
              return assert.fail("Unexpected Inbox read");
            }),
        },
      } as never),
    );
    const batch = {
      ...input,
      name: "inbox_decide",
      arguments: {
        decisions: ["another-members-page", "message"].map((pageId) => ({
          pageId,
          decision: { type: "done" as const },
        })),
      },
    };
    const first = yield* execute(batch);
    const retry = yield* execute(batch);
    assert.nestedPropertyVal(
      first.structuredContent,
      "results[0].error.code",
      "inbox_row_unavailable",
    );
    assert.nestedPropertyVal(first.structuredContent, "results[1].undoToken", "undo");
    assert.nestedPropertyVal(retry.structuredContent, "results[1].replay", true);
    assert.strictEqual(receipts.size, 1);
  }),
);
