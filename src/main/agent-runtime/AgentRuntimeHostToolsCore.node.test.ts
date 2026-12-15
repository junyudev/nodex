import type { NodexAgentTurnContext } from "../../shared/nodex-agent-authority";
import { runWithScenarioCore } from "../../../scripts/scenarios/adapters/core-client-seed-runtime";
import { expect, test } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { components } from "@nodex/core-protocol";
import { withCoreScenario } from "../../../scripts/scenarios/harness/core-scenario-harness";
import { prepareSeededAutomationCheck } from "../../../scripts/scenarios/seed/automation-event";
import { createUuidV7 } from "../../shared/uuid-v7";
import { createHostedAppToolCaller } from "../app-tools/AppToolCaller";
import { hostToolTestServices } from "../app-tools/host-tools.test-support";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import type { ProjectWorkspaceRead, ProjectWorkspaceApplyInput } from "../core-client/types";
import { CoreModules } from "../core-runtime/CoreModules";
import { WaitObserver } from "../../host/waits/WaitObserver";
import { AgentRuntimeApplication } from "./AgentRuntimeApplication";
import { BrowserUseRuntime } from "../host-runtime/BrowserUseRuntime";
import { ComputerUseRuntime } from "../host-runtime/ComputerUseRuntime";
import { make } from "./AgentRuntimeHostTools";

it.effect(
  "capabilities honor the calling Runtime chat's attachment and publish only browser names",
  () => {
    const authority = {
      threadId: "thread",
      turnId: "turn",
      rootThreadId: "thread",
      actorProjectId: "project",
      libraryId: "library",
      storeEpoch: "epoch",
      admittedAtMs: 1,
    };
    const dia = { family: "dia", name: "Dia", extensionInstanceId: "extension-instance" };
    return Effect.gen(function* () {
      const execute = yield* make;
      for (const attached of [true, false]) {
        const result = yield* execute(
          createHostedAppToolCaller({
            backend: "claudeAgent",
            authority,
            callId: "call",
            generation: 1,
            isActive: () => true,
            capture: Effect.succeed(authority),
            desktopTools: {
              kind: "local",
              attachment: attached ? { browserBackends: ["chrome"], computerUse: true } : null,
            },
          }),
          "get_app_capabilities",
          {},
        );
        expect(result.structuredContent?.desktopTools).toMatchObject({
          browser: attached
            ? {
                available: true,
                entry: expect.stringContaining("Browser skill"),
                connectedBrowsers: [{ family: "dia", name: "Dia" }],
              }
            : { available: false },
          computerUse: attached
            ? { available: true, entry: expect.stringContaining("Computer Use skill") }
            : { available: false },
        });
        if (attached) expect(JSON.stringify(result)).not.toContain(dia.extensionInstanceId);
      }
    }).pipe(
      Effect.provideService(BrowserUseRuntime, {
        availableBackends: () => ["iab", "chrome"],
        readConnectedBrowsers: Effect.succeed([
          dia,
          { ...dia, extensionInstanceId: "another-instance" },
        ]),
      } as unknown as BrowserUseRuntime["Service"]),
      Effect.provideService(ComputerUseRuntime, {
        current: () => ({ status: "available" }),
      } as ComputerUseRuntime["Service"]),
      Effect.provide(hostToolTestServices),
    );
  },
);

type Model = components["schemas"];
test("decision runs assess events and active work chats reply to the GitHub requester", async () => {
  await withCoreScenario(
    { scenarioId: "automations/events" },
    async ({ client, manifest, runtime }) => {
      const { sessionId, provenance, command } = await prepareSeededAutomationCheck(client, 2);
      const a = provenance.authority;
      await client.recordAgentRun({
        session_id: sessionId,
        run_id: a.turn_id,
        driver: "codex",
        label: "Codex",
      });
      const authority = {
        threadId: a.thread_id,
        rootThreadId: a.root_thread_id,
        turnId: a.turn_id,
        actorProjectId: a.actor_project_id,
        libraryId: a.library_id,
        storeEpoch: a.store_epoch,
        admittedAtMs: Date.now(),
        runtime: {
          sessionId,
          runtimeId: a.runtime!.runtime_id,
          turnKind: "run" as const,
        },
      };
      const services = Layer.mergeAll(
        hostToolTestServices,
        Layer.mock(CoreAuthority, { identity: { profileId: provenance.profile_id } } as never),
        Layer.mock(CoreModules, {
          workspace: {
            read: (read: ProjectWorkspaceRead) =>
              Effect.tryPromise(() => client.workspaceRead(read)),
            admitToolOperation: (input: Parameters<typeof client.admitAppToolOperation>[0]) =>
              Effect.tryPromise(() => client.admitAppToolOperation(input)),
            apply: (input: ProjectWorkspaceApplyInput) =>
              Effect.tryPromise(() => client.workspaceApply(input)),
          },
        } as never),
        Layer.succeed(WaitObserver, {
          observe: () =>
            Effect.succeed({ probe: { kind: "pending" as const }, summary: "Scheduled" }),
        }),
        Layer.mock(AgentRuntimeApplication, { runOutcome: () => Effect.succeed(null) } as never),
      );
      const call = (
        name: string,
        input: Record<string, unknown>,
        callerAuthority: NodexAgentTurnContext = authority,
      ) =>
        runWithScenarioCore(
          runtime,
          Effect.gen(function* () {
            const execute = yield* make.pipe(Effect.provide(services));
            return yield* execute(
              createHostedAppToolCaller({
                backend: "codex",
                authority: callerAuthority,
                callId: createUuidV7(),
                generation: 1,
                isActive: () => true,
                capture: Effect.succeed(callerAuthority),
              }),
              name,
              input,
            );
          }),
        );
      const read = await call("automation_assessment_read", {
        request_id: command.request_id,
        generation: command.generation,
        resource: "triggers",
      });
      expect(read.isError, JSON.stringify(read)).toBeUndefined();
      expect(read.structuredContent).toMatchObject({
        kind: "resource",
        value: {
          request_id: command.request_id,
          items: command.automation_assessments[0]!.evidence_ids.map((id) =>
            expect.objectContaining({ id, kind: "check" }),
          ),
        },
      });
      const { kind: _, ...submission } = command;
      expect(await call("automation_assessment_submit", submission)).toMatchObject({
        structuredContent: { recorded: true, requeued: false },
      });
      expect(
        await client.workspaceRead({
          kind: "automation_assessments",
          read: { kind: "request", request_id: command.request_id },
        }),
      ).toMatchObject({ value: { value: { request: null } } });

      // An independently discovered issue enters Inbox through the public Source boundary.
      const source = await client.workspaceRead({
        kind: "sources",
        read: { kind: "sources", after_id: null, limit: 100 },
      });
      if (source.value.kind !== "sources" || source.value.value.kind !== "sources")
        throw new Error("Missing Source");
      const s = source.value.value.sources.find((s) => s.id === "github:automation-events")!;
      const applySource = (command: Model["SourceCommand"]) =>
        client.workspaceApply({ operationId: createUuidV7(), intent: { kind: "source", command } });
      const revision = s.revision + 1;
      await applySource({
        kind: "configure_source",
        source_id: s.id,
        expected_revision: s.revision,
        enabled: true,
        config: { ...s.config, discovery: { ...s.config.discovery, assigned: true } },
      });
      const token = createUuidV7();
      await applySource({
        kind: "claim_source_partition",
        source_id: s.id,
        config_revision: revision,
        partition: "repo:10",
        lease_token: token,
        lease_duration_ms: 120000,
      });
      const positions = await client.workspaceRead({
        kind: "sources",
        read: { kind: "positions", source_id: s.id, after_partition: null, limit: 1 },
      });
      if (positions.value.kind !== "sources" || positions.value.value.kind !== "positions")
        throw new Error("Missing position");
      const position = positions.value.value.positions[0]!;
      const thread: Model["ExternalThread"] = {
        id: "github:github.com:10:778",
        host: "github.com",
        repository_id: "10",
        repository: "nodex/scenario",
        number: 778,
        kind: "issue",
        url: "https://github.com/nodex/scenario/issues/778",
        title: "Fix docs",
        state: "open",
        observation_revision: 0,
        observations: {},
      };
      await applySource({
        kind: "ingest_source_batch",
        source_id: s.id,
        config_revision: revision,
        partition: "repo:10",
        expected_position: position.revision,
        lease_token: token,
        threads: [thread],
        triggers: [
          {
            semantic_key: "github:github.com:10:assigned:778",
            kind: "discovery_assigned",
            occurred_at_ms: Date.now(),
            actor_login: "person",
            actor_class: "person",
            thread_id: thread.id,
            text: "Please fix the docs",
            metadata: {},
            url: thread.url,
          },
        ],
        next_position: position.cursor,
        next_poll_at_ms: 0,
        quarantine: [],
        thread_failures: [],
      });
      const inbox = await client.workspaceRead({
        kind: "inbox_window",
        scope: { kind: "library" },
        filter: "inbox",
        window: { after: null, first: 100 },
      });
      if (inbox.value.kind !== "inbox_window") throw new Error("Missing Inbox");
      const entry = inbox.value.items.items.find((item) => item.source.kind === "github")!;
      expect(entry).toBeDefined();
      const workSessionId = createUuidV7();
      const workThreadId = createUuidV7();
      await client.workspaceApply({
        operationId: createUuidV7(),
        intent: {
          kind: "dispatch_inbox_entries",
          proposal_id: createUuidV7(),
          page_ids: [entry.page_id],
          basis: [entry.basis],
          expected_store_epoch: client.handshake.store_epoch,
          action: {
            type: "new_chat",
            project_id: manifest.projectId,
            prompt: "Fix the docs",
            additions: [],
            agent: null,
          },
          execution_selection: {
            model_selection: { instanceId: "codex", model: "model" },
            interaction_mode: "default",
          },
          session_id: workSessionId,
        },
      });
      await client.workspaceApply({
        operationId: createUuidV7(),
        intent: {
          kind: "create_agent_runtime_session",
          session_id: workSessionId,
          project_id: manifest.projectId,
          title: thread.title,
          initial_page_ids: [entry.page_id],
          runtime_id: authority.runtime.runtimeId,
          runtime_thread_id: workThreadId,
          launch_request_id: createUuidV7(),
        },
      });
      const work = {
        ...authority,
        threadId: workThreadId,
        rootThreadId: workThreadId,
        turnId: createUuidV7(),
        actorProjectId: manifest.projectId,
        runtime: { ...authority.runtime, sessionId: workSessionId },
      };
      await client.recordAgentRun({
        session_id: workSessionId,
        run_id: work.turnId,
        driver: "codex",
        label: "Codex",
      });
      // An exact time survives tool admission and Core persistence, even off a minute boundary.
      const at = new Date(Date.now() + 123_456).toISOString();
      const registration = { at, idempotencyKey: "scheduled-check" };
      const waiting = await call("wait_for", registration, work);
      expect(waiting, JSON.stringify(waiting)).toMatchObject({
        structuredContent: { waiting: true, until: at },
      });
      const waitId = waiting.structuredContent?.waitId;
      // A new tool call after a lost reply must recover the same registration.
      expect(await call("wait_for", registration, work)).toMatchObject({
        structuredContent: { waiting: true, waitId, until: at },
      });
      const sessionWaits = () =>
        client.workspaceRead({
          kind: "waits",
          read: { kind: "session", session_id: workSessionId },
        });
      expect(await sessionWaits()).toMatchObject({
        value: { value: { live: [{ id: waitId, deadline_at_ms: Date.parse(at) }] } },
      });
      await call("cancel_wait", { waitId }, work);
      expect(await sessionWaits()).toMatchObject({
        value: { value: { live: [], ended: [{ id: waitId, state: "canceled" }] } },
      });
      const reply = await call(
        "reply_to_origin",
        {
          pageId: entry.page_id,
          body: "I have started on this request.",
        },
        work,
      );
      expect(reply, JSON.stringify(reply)).toMatchObject({
        structuredContent: { pageId: entry.page_id, queued: true },
      });
      const outbox = await client.workspaceRead({
        kind: "sources",
        read: { kind: "channel_outbox", limit: 100, after_id: null, include_terminal: false },
      });
      expect(outbox).toMatchObject({
        value: {
          kind: "sources",
          value: {
            kind: "channel_outbox",
            items: [expect.objectContaining({ page_id: entry.page_id })],
          },
        },
      });
    },
  );
});
