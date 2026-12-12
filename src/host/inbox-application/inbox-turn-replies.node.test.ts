import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HostInvocation } from "../HostInvocation";
import { createUuidV7 } from "../../shared/uuid-v7";
import { createBoundedOperationId } from "../../shared/operation-identity";
import { DEFAULT_INBOX_SETTINGS, LIBRARY_INBOX, projectInbox } from "../../shared/inbox";
import { bindTestRouting, captureInbox, inboxOverRealCore } from "./InboxApplication.test-support";
import { writeRoutingConsent } from "./InboxRoutingConsent";
import type { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
type Runtime = AgentRuntimeApplication["Service"];
const pendingQuestion = Effect.gen(function* () {
  let selected = "";
  const f = yield* inboxOverRealCore(
    Effect.void,
    undefined,
    () => ({ ...DEFAULT_INBOX_SETTINGS, suggestions: "on_request" }),
    {
      control: ({ sessionId }) => {
        selected = sessionId;
        return Effect.succeed({
          threadId: "thread:new",
          snapshot: {
            projection: {
              runtimeRequests: [
                {
                  id: "request",
                  nodeId: "node",
                  kind: "user_input",
                  status: "pending",
                  responseCapability: { type: "live" },
                },
              ],
              nodes: [{ id: "node", threadId: "thread:new", runId: "run" }],
            },
          },
        } as unknown as Effect.Success<ReturnType<Runtime["control"]>>);
      },
      observeSessionMetadata: () =>
        Effect.succeed({
          details: {
            pendingRequests: [
              {
                id: "request",
                kind: "question",
                questions: [
                  {
                    id: "choice",
                    question: "Which approach?",
                    options: [{ label: "Small change" }],
                    allowCustomAnswer: false,
                  },
                ],
              },
            ],
          },
        } as unknown as NonNullable<Effect.Success<ReturnType<Runtime["observeSessionMetadata"]>>>),
    },
  );
  const page = createUuidV7();
  const chat = createUuidV7();
  yield* Effect.promise(async () => {
    await f.client.workspaceApply({
      operationId: createUuidV7(),
      intent: {
        kind: "create_page_for",
        for: { kind: "project", project_id: f.projectId },
        page_id: page,
        document_id: createUuidV7(),
        title: "Choose approach",
      },
    });
    await f.client.workspaceApply({
      operationId: createUuidV7(),
      intent: {
        kind: "create_agent_runtime_session",
        session_id: chat,
        project_id: f.projectId,
        title: "Current work",
        initial_page_ids: [page],
        runtime_id: "test-runtime",
        runtime_thread_id: "thread:new",
        launch_request_id: createUuidV7(),
      },
    });
    await f.client.workspaceApply({
      operationId: createUuidV7(),
      intent: {
        kind: "record_session_execution",
        session_id: chat,
        expected_revision: 0,
        observation: {
          state: "waiting",
          runId: "run",
          runStartedAt: 0,
          pendingRequestIds: ["request"],
          pendingRequests: [
            {
              id: "request",
              kind: "question",
              question: "Which approach?",
              options: ["Small change"],
            },
          ],
          queue: null,
          terminalStatus: null,
          personStopped: false,
          stalled: false,
          progressFingerprint: "question",
          progressSince: 0,
        },
      },
    });
  });
  return { ...f, page, chat, selected: () => selected };
});

it.effect("answers the active chat's exact pending question without creating intake", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* pendingQuestion;
      const { page, chat } = f;
      const item = (yield* f.inbox.window({ scope: LIBRARY_INBOX, filter: "inbox" })).items.find(
        (row) => row.pageId === page,
      );
      assert.equal(item?.rowKind, "turn");
      const input = {
        operationId: createBoundedOperationId("test.turn.reply"),
        pageId: createUuidV7(),
        documentId: createUuidV7(),
        issuedAt: Date.now(),
        storeEpoch: (yield* f.inbox.summary({ scope: LIBRARY_INBOX })).storeEpoch,
        scope: LIBRARY_INBOX,
        replyToPageId: page,
        turnEpisode: item!.turn!.turn.episode,
        body: "Small change",
      };
      yield* f.inbox.send(input);
      assert.equal(f.selected(), chat);
      const outbox = yield* f.inbox.outbox(10);
      const delivery = outbox.find((work) => work.session_id === chat);
      assert.equal(delivery?.final_text, "Small change");
      assert.deepEqual(delivery?.question_response, {
        request_id: "request",
        run_id: "run",
        question_id: "choice",
        answer: "Small change",
      });
      assert.isFalse(
        (yield* f.inbox.window({ scope: LIBRARY_INBOX, filter: "inbox" })).items.some(
          (row) => row.pageId === input.pageId,
        ),
      );
      yield* Effect.flip(
        f.inbox.send({
          ...input,
          operationId: createBoundedOperationId("test.turn.ambiguous"),
          body: "A different choice",
        }),
      );
      assert.equal(
        (yield* f.inbox.outbox(10)).filter((work) => work.session_id === chat).length,
        1,
      );
    }),
  ),
);

it.effect("sends a Member to the connected desktop before replying to a native Turn", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* inboxOverRealCore();
      const page = createUuidV7();
      const chat = createUuidV7();
      const thread = createUuidV7();
      yield* Effect.promise(async () => {
        await f.client.workspaceApply({
          operationId: createUuidV7(),
          intent: {
            kind: "create_page_for",
            for: { kind: "project", project_id: f.projectId },
            page_id: page,
            document_id: createUuidV7(),
            title: "Native work",
          },
        });
        await f.client.workspaceApply({
          operationId: createUuidV7(),
          intent: {
            kind: "create_session",
            session_id: chat,
            project_id: f.projectId,
            title: "Native chat",
            initial_page_ids: [page],
          },
        });
        await f.client.workspaceApply({
          operationId: createUuidV7(),
          intent: {
            kind: "upsert_thread",
            thread_id: thread,
            patch: {
              project_id: f.projectId,
              thread_name: "Native chat",
              created_at: 1,
              updated_at: 1,
              linked_at: new Date().toISOString(),
            },
          },
        });
        await f.client.workspaceApply({
          operationId: createUuidV7(),
          intent: {
            kind: "mutate_session",
            session_id: chat,
            intent: { kind: "link_thread", thread_id: thread, expected_project_id: f.projectId },
          },
        });
        await f.client.workspaceApply({
          operationId: createUuidV7(),
          intent: {
            kind: "record_session_execution",
            session_id: chat,
            expected_revision: 0,
            observation: {
              state: "waiting",
              runId: "run",
              runStartedAt: 0,
              pendingRequestIds: ["question"],
              pendingRequests: [{ id: "question", kind: "question", question: "Continue?" }],
              queue: null,
              terminalStatus: null,
              personStopped: false,
              stalled: false,
              progressFingerprint: "question",
              progressSince: 0,
            },
          },
        });
      });
      const row = yield* f.inbox.entry(page);
      assert.equal(row?.rowKind, "turn");
      const member = Effect.provideService(HostInvocation, "member-proof");
      const reason = "Continue this chat on its desktop.";
      const destination = yield* f.inbox.replyDestination(page, "Continue").pipe(member);
      assert.deepEqual(destination, {
        kind: "unavailable",
        chat: { sessionId: chat, title: "Native chat" },
        reason,
      });
      const error = yield* f.inbox
        .send({
          operationId: createBoundedOperationId("test.native.turn.reply"),
          pageId: createUuidV7(),
          documentId: createUuidV7(),
          issuedAt: Date.now(),
          storeEpoch: f.identity.storeEpoch,
          scope: LIBRARY_INBOX,
          replyToPageId: page,
          turnEpisode: row!.turn!.turn.episode,
          body: "Continue",
        })
        .pipe(member, Effect.flip);
      assert.equal(error.message, reason);
      assert.equal((yield* f.inbox.entry(page))?.turn?.turn.episode, row!.turn!.turn.episode);
    }),
  ),
);

it.effect.each([false, true])(
  "tidies mixed intake and Turn advice with auto-handle %s",
  (automatic) =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* pendingQuestion;
        const { inbox, core, page, chat } = f;
        const scope = projectInbox(f.projectId);
        const report = yield* captureInbox(inbox, "Nightly checks finished successfully.", scope);
        const adviceId = createUuidV7();
        const proposalId = createUuidV7();
        const requestId = createUuidV7();
        const body = "Small change";
        const instruction = "Mark the nightly report done and choose Small change.";
        yield* writeRoutingConsent(core, automatic ? ["file_messages", "answer_chats"] : []);

        const { value: tidy } = yield* inbox.requestTidy({
          requestId,
          scope,
          pageIds: [report.pageId, page],
          instruction,
        });
        assert.deepEqual(tidy.requestIds, [`${requestId}:1`]);
        assert.sameMembers([...tidy.pageIds], [report.pageId, page]);
        const request = yield* inbox.suggestionRequest(tidy.requestIds[0]!);
        if (!request) return assert.fail("Expected a pending tidy");
        assert.equal(request.mode, "tidy");
        assert.equal(request.instruction, instruction);
        const turn = request.context.turns?.find((turn) => turn.page_id === page);
        if (!turn) return assert.fail("Expected the active question in the request");
        const episode = turn.turn.episode;
        const sessionId = yield* bindTestRouting(f, request);
        yield* inbox.settleSuggestion({
          request_id: request.request_id,
          generation: request.generation,
          decision_session_id: sessionId,
          titles: [],
          suggestions: [
            {
              proposal_id: proposalId,
              page_ids: [report.pageId],
              action: { type: "mark_done" },
              entry_kind: "note",
              summary: "Mark the report done",
              rationale: "There is no follow-up.",
              explicit_request: false,
            },
          ],
          turn_advice: [
            {
              advice_id: adviceId,
              page_id: page,
              episode,
              action: { type: "reply", body },
              summary: "Choose the small change",
              rationale: "The tidy instruction chose this option.",
            },
          ],
          produced_by: "Nodex",
          error: null,
          automatic_dispatch: true,
        });
        assert.deepInclude((yield* inbox.entry(page))?.turn?.advice, {
          advice_id: adviceId,
          episode,
          action: { type: "reply", body },
        });
        if (automatic) {
          yield* inbox.autoConfirm;
          yield* inbox.autoConfirm;
          const handled = yield* inbox.entry(report.pageId);
          assert.equal(handled?.proposal?.confirmedBy, "nodex");
          assert.equal(handled?.pageStatus?.id, "done");
          const { rows } = yield* inbox.activity({ scope, filter: "decisions" });
          assert.isTrue(rows.some((row) => row.page_id === page && row.actor.type === "service"));
        } else {
          const result = yield* inbox.decideTurn({
            operationId: createBoundedOperationId("test.inbox.decide-turn"),
            pageId: page,
            episode,
            adviceId,
            decision: { type: "reply", body },
          });
          assert.equal(result.value.sessionId, chat);

          const { item, storeEpoch } = yield* inbox.message(report.pageId);
          const proposal = item.proposal;
          if (!proposal) return assert.fail("Expected a Mark done proposal");
          const prepared = yield* inbox.prepareConfirmation({
            kind: "proposal",
            storeEpoch,
            proposalId,
            expectedRevision: proposal.revision,
            basis: proposal.basis,
          });
          if (prepared.kind !== "proposal") return assert.fail("Expected a prepared proposal");
          const { kind: _kind, ...confirmation } = prepared;
          const { value: done } = yield* inbox.confirm(confirmation);
          assert.equal((yield* inbox.entry(report.pageId))?.pageStatus?.id, "done");
          if (!done.undoToken) return assert.fail("Expected an Undo token");
          yield* inbox.undo({
            operationId: createBoundedOperationId("test.inbox.undo-mark-done"),
            undoToken: done.undoToken,
          });
          assert.isTrue((yield* inbox.entry(report.pageId))?.waiting);
        }
        const deliveries = (yield* inbox.outbox(10)).filter((work) => work.session_id === chat);
        assert.lengthOf(deliveries, 1);
        assert.equal(deliveries[0]?.question_response?.answer, body);
      }),
    ),
);
