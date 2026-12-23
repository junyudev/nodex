import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import { AgentBackendRegistry } from "../../main/agent-backend/AgentBackendRegistry";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { ProjectWorkspace } from "../../main/project-application/ProjectWorkspace";
import { ApplicationSettings } from "../../main/settings/ApplicationSettings";
import { CODEX_AGENT_BACKEND_BINDING } from "../../shared/agent-backend";
import { isAgentRuntimeEffortOption } from "../../shared/agent-runtime-provider";
import { agentDefinition, sameAgentDriver } from "../../shared/agents/registry";
import { offeredCodexServiceTier } from "../../shared/codex-service-tier";
import { resolveInboxModel, type InboxAgentChoice } from "../../shared/inbox";
import { isManagedRuntimeInstanceId } from "../../shared/managed-runtime-instances";
import {
  automaticDefaultModel,
  isModelOn,
  modelHasAutomaticRate,
  modelIsOn,
} from "../../shared/model-policy";
import { localProjectSourceRoots } from "../../shared/project-sources";
import type { Automation, AutomationCreateInput } from "../../shared/types";
import { AutomationExecutionError, fail } from "./AutomationExecutionError";

const modelOption = (
  provider: AgentRuntimeOperations["providers.read"]["output"][number],
  model: string,
  effort: string | null,
  tier: string | null,
) => {
  const selected = provider.models.find((item) => item.slug === model);
  if (!selected) return null;
  const options: Array<{ id: string; value: string | boolean }> = [];
  const descriptors = selected.capabilities?.optionDescriptors ?? [];
  for (const [option, value, offered] of [
    [
      descriptors.find(isAgentRuntimeEffortOption),
      effort,
      (ids: readonly string[], chosen: string) => (ids.includes(chosen) ? chosen : null),
    ],
    [descriptors.find((item) => /tier/i.test(item.id)), tier, offeredCodexServiceTier],
  ] as const) {
    if (value === null) continue;
    const id =
      option?.type === "select"
        ? offered(
            option.options.map((item) => item.id),
            value,
          )
        : null;
    if (!option || !id) return null;
    options.push({ id: option.id, value: id });
  }
  return options;
};

/** Validation and launch share the same resolved inputs, including a reviewed Inbox choice. */
export const makeReadiness = Effect.gen(function* () {
  const core = yield* CoreModules;
  const workspace = yield* ProjectWorkspace;
  const application = yield* AgentRuntimeApplication;
  const settings = yield* ApplicationSettings;
  const backends = yield* AgentBackendRegistry;
  const fs = yield* FileSystem.FileSystem;
  const readPageFile = (page_id: string, file_kind: "meta_yaml" | "body_markdown") =>
    core.library
      .read({ kind: "page_projection_file", page_id, file_kind }, undefined, null)
      .pipe(
        Effect.flatMap(({ value }) =>
          value.kind === "page_projection_file"
            ? Effect.succeed(value.value)
            : Effect.fail(fail("unknown")),
        ),
      );
  const readStandingPage = (page_id: string) =>
    readPageFile(page_id, "meta_yaml").pipe(
      Effect.map((metadata) => ({
        title: metadata.metadata?.title_markdown || "Untitled",
        pageKey: metadata.page_key ?? page_id,
      })),
    );
  const readRunbook = Effect.fn("Automation.readRunbook")(
    function* (page_id: string) {
      const page = yield* readStandingPage(page_id);
      const { content } = yield* readPageFile(page_id, "body_markdown");
      return { ...page, body: content };
    },
    Effect.mapError(() => fail("runbook_missing")),
  );
  const readMaintainedPage = Effect.fn("Automation.readMaintainedPage")(
    readStandingPage,
    Effect.mapError(() => fail("maintained_page_missing")),
  );

  const checkDirectory = (folder: string) =>
    fs.stat(folder).pipe(
      Effect.mapError(() => fail("folder_missing", { folder })),
      Effect.flatMap((stat) =>
        stat.type === "Directory" ? Effect.void : Effect.fail(fail("folder_missing", { folder })),
      ),
    );

  const checkFolders = Effect.fn("Automation.checkFolders")(function* (
    projectId: string,
    folders: readonly string[],
  ) {
    const project = yield* workspace.getProject(projectId);
    if (!project || project.lifecycle !== "active")
      return yield* fail("project_unavailable", { project: project?.name ?? projectId });
    if (!folders.length) return yield* fail("no_folder");
    const roots = localProjectSourceRoots(project.sources);
    for (const folder of folders) {
      if (!roots.includes(folder)) return yield* fail("folder_missing", { folder });
      yield* checkDirectory(folder);
    }
  });

  const heartbeat = Effect.fn("Automation.heartbeat")(
    function* (sessionId: string | null | undefined) {
      if (!sessionId) return yield* fail("chat_unavailable");
      const session = yield* workspace.getProjectSession(sessionId);
      if (!session?.executionRef || session.archived) return yield* fail("chat_unavailable");
      const target = yield* application.inspect({ sessionId });
      if (target.thread.archivedAt !== null) return yield* fail("chat_unavailable");
      return target;
    },
    Effect.mapError(() => fail("chat_unavailable")),
  );

  const inputs = {
    catalog: Effect.suspend(() => application.catalog()),
    settings: Effect.suspend(() => settings.snapshot()),
    members: Effect.suspend(() => core.library.read({ kind: "members" }, undefined, null)),
  };
  const prepare = Effect.fn("Automation.prepare")(
    function* (
      input: AutomationCreateInput,
      current?: Automation | null,
      override?: InboxAgentChoice | null,
      reads: typeof inputs = inputs,
    ) {
      const binding =
        input.backendBinding ?? current?.backendBinding ?? CODEX_AGENT_BACKEND_BINDING;
      const instanceId = override?.instanceId ?? binding.instanceId;
      const fallback = agentDefinition(binding.driver).label;
      const catalog = yield* reads.catalog.pipe(
        Effect.mapError(() => fail("agent_unavailable", { agent: fallback })),
      );
      const target =
        input.kind === "heartbeat"
          ? yield* heartbeat(input.targetSessionId ?? current?.targetSessionId)
          : null;
      if (target && target.thread.providerInstanceId !== instanceId) {
        const actual = catalog.find((p) => p.instanceId === target.thread.providerInstanceId);
        return yield* fail("chat_agent_mismatch", {
          agent: actual?.displayName ?? agentDefinition(target.thread.providerDriver).label,
        });
      }
      const provider = catalog.find((item) => item.instanceId === instanceId);
      const agent =
        provider?.displayName ?? (provider ? agentDefinition(provider.driver).label : fallback);
      if (
        !provider?.enabled ||
        !provider.installed ||
        provider.status === "error" ||
        provider.status === "disabled" ||
        provider.auth?.status === "unauthenticated" ||
        provider.availability === "unavailable" ||
        (instanceId === binding.instanceId && !sameAgentDriver(provider.driver, binding.driver))
      )
        return yield* fail("agent_unavailable", { agent });
      if (
        instanceId === binding.instanceId &&
        agentDefinition(binding.driver).profileBased &&
        !isManagedRuntimeInstanceId(instanceId)
      )
        yield* backends
          .resolve(binding)
          .pipe(Effect.mapError(() => fail("agent_unavailable", { agent })));
      const policy = (yield* reads.settings).modelPolicy;
      const requested = override ? override.model : input.model;
      const model =
        requested ??
        automaticDefaultModel(policy, {
          ...provider,
          models: provider.models.filter((candidate) => modelHasAutomaticRate(provider, candidate)),
        })?.slug;
      const row = provider.models.find((item) => item.slug === model);
      const params = { agent, model: row?.name || model || "" };
      if (!model || !row) return yield* fail("model_unavailable", params);
      if (!isModelOn(policy, provider, model) || !modelIsOn(row))
        return yield* fail("model_off", params);
      const reviewed = override ? resolveInboxModel(catalog, { ...override, model }, "chat") : null;
      if (reviewed && reviewed.kind !== "ready") return yield* fail("agent_unavailable", { agent });
      const options = reviewed
        ? (reviewed.selection.options ?? [])
        : modelOption(
            provider,
            model,
            input.reasoningEffort === undefined
              ? (current?.reasoningEffort ?? null)
              : input.reasoningEffort,
            input.serviceTier === undefined ? (current?.serviceTier ?? null) : input.serviceTier,
          );
      if (!options) return yield* fail("model_unavailable", params);
      const owner = input.ownerMemberId ?? current?.ownerMemberId;
      if (owner) {
        const { value } = yield* reads.members;
        if (
          value.kind !== "members" ||
          !value.items.some((item) => item.id === owner && item.lifecycle === "active")
        )
          return yield* fail("owner_unavailable");
      }
      const projectId = input.projectId === undefined ? current?.projectId : input.projectId;
      if (input.kind !== "heartbeat" && projectId) yield* checkFolders(projectId, input.cwds ?? []);
      // A script trigger runs its command in an existing folder.
      const scriptFolder =
        input.trigger.kind === "script"
          ? (input.trigger.workingDirectory ??
            (current?.trigger.kind === "script" ? current.trigger.workingDirectory : null))
          : null;
      if (scriptFolder) yield* checkDirectory(scriptFolder);
      const pages = {
        runbook: input.runbookPageId ? yield* readRunbook(input.runbookPageId) : null,
        maintained: input.maintainedPageId
          ? yield* readMaintainedPage(input.maintainedPageId)
          : null,
      };
      return {
        selected: { instanceId: provider.instanceId, model, options },
        params,
        pages,
        target,
      };
    },
    Effect.mapError((error) =>
      error instanceof AutomationExecutionError ? error : fail("unknown", {}, error, "admission"),
    ),
  );

  const automationReadiness = (definition: Automation, reads: typeof inputs = inputs) =>
    prepare(definition, null, null, reads).pipe(
      Effect.match({ onSuccess: () => null, onFailure: (error) => error.failure }),
    );

  // Each list observes a single catalog and policy without retaining them across refreshes.
  const withReadiness = Effect.fn("Automation.withReadiness")(function* (
    items: readonly Automation[],
  ) {
    const reads = {
      catalog: yield* Effect.cached(inputs.catalog),
      settings: yield* Effect.cached(inputs.settings),
      members: yield* Effect.cached(inputs.members),
    };
    return yield* Effect.forEach(
      items,
      (item) =>
        automationReadiness(item, reads).pipe(Effect.map((readiness) => ({ ...item, readiness }))),
      { concurrency: 4 },
    );
  });
  return { prepare, automationReadiness, withReadiness };
});
