import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  PLUGIN_CATALOG_LOAD_DEADLINE,
  type PluginCatalogCache,
} from "../../host/agent-plugins/PluginCatalogCache";
import { includesProject, pluginLabels } from "../../host/agent-plugins/PluginCatalog";
import { PluginCatalogSource } from "../../host/agent-plugins/PluginCatalogSource";
import type { AgentRuntimeLaunch, AgentRuntimeLaunchRequest } from "../../shared/agent-runtime-api";
import {
  systemPromptOptions,
  type ChatSystemPrompt,
  type ModSystemPromptEntry,
  type SystemPromptOption,
} from "../../shared/system-prompts";
import { getMainIntl } from "../i18n/main-intl";
import { ApplicationSettings } from "../settings/ApplicationSettings";

/** Why a chat cannot start on the chosen system prompt, in words the person can act on. */
export class SystemPromptUnavailable extends Schema.TaggedError<SystemPromptUnavailable>()(
  "SystemPromptUnavailable",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

const gone = () =>
  new SystemPromptUnavailable({
    message: getMainIntl().formatMessage({
      id: "main.systemPrompts.gone",
      defaultMessage:
        "The system prompt this chat was to start with is no longer available. Choose another one and send again.",
    }),
  });
const unreadable = (cause?: unknown) =>
  new SystemPromptUnavailable({
    message: getMainIntl().formatMessage({
      id: "main.systemPrompts.unreadable",
      defaultMessage: "Couldn’t read the system prompt this chat was to start with. Try again.",
    }),
    ...(cause === undefined ? {} : { cause }),
  });

// A list follows the current catalog, never one a change has made stale.
const listCatalogRead = { maxWait: PLUGIN_CATALOG_LOAD_DEADLINE, freshOnly: true } as const;
// A send waits briefly for a reread in progress, then takes the words from the plugins last read.
const sendCatalogRead = { maxWait: "10 seconds" } as const;

export interface SystemPromptsService {
  /** What the Mods that are on for this Project bring, in the order the Mods are listed. */
  readonly fromMods: (
    projectId: string | null,
  ) => Effect.Effect<readonly ModSystemPromptEntry[], SystemPromptUnavailable>;
  /** Every system prompt a chat in this Project can start with, the person's own first. */
  readonly options: (
    projectId: string | null,
  ) => Effect.Effect<readonly SystemPromptOption[], SystemPromptUnavailable>;
  /** What a chat in this Project that starts on this one keeps. */
  readonly resolve: (
    id: string,
    projectId: string | null,
  ) => Effect.Effect<ChatSystemPrompt, SystemPromptUnavailable>;
}

/**
 * Every system prompt a chat can start with: the ones the person keeps, and the ones their Mods
 * bring. A chat gets a copy of the words here, so nothing that happens to a prompt later reaches it.
 */
export class SystemPrompts extends Context.Service<SystemPrompts, SystemPromptsService>()(
  "nodex/main/SystemPrompts",
) {}

type Settings = Pick<ApplicationSettings["Service"], "snapshot">;
const savedOptions = (settings: Settings) =>
  settings.snapshot().pipe(
    Effect.map(({ agentRuntime }) =>
      systemPromptOptions(agentRuntime.systemPrompts, [], getMainIntl()),
    ),
    Effect.mapError(unreadable),
  );
const find = (options: readonly SystemPromptOption[], id: string) =>
  options.find((option) => option.id === id)?.prompt;

export const make = ({
  catalog,
  settings,
}: {
  readonly catalog: Pick<PluginCatalogCache, "read">;
  readonly settings: Settings;
}): SystemPromptsService => {
  const readMods = Effect.fnUntraced(function* (
    projectId: string | null,
    wait: Parameters<PluginCatalogCache["read"]>[1],
  ) {
    const snapshot = yield* catalog.read(projectId, wait);
    if (!snapshot) return yield* unreadable();
    return snapshot.entries.flatMap((plugin): ModSystemPromptEntry[] => {
      if (!includesProject(plugin.scope, projectId)) return [];
      return (plugin.package?.mod?.systemPrompts ?? []).map((prompt) => ({
        ...prompt,
        pluginId: plugin.id,
        ...pluginLabels(plugin),
        presentation: {
          logoUrl: plugin.presentation?.logoUrl,
          logoDarkUrl: plugin.presentation?.logoDarkUrl,
          target: plugin.presentation?.target,
        },
      }));
    });
  });
  const fromMods = (projectId: string | null) => readMods(projectId, listCatalogRead);
  return {
    fromMods,
    options: Effect.fn("SystemPrompts.options")(function* (projectId) {
      const saved = yield* savedOptions(settings);
      return [...saved, ...systemPromptOptions([], yield* fromMods(projectId), getMainIntl())];
    }),
    resolve: Effect.fn("SystemPrompts.resolve")(function* (id, projectId) {
      // The person's own never wait for the installed plugins.
      const own = find(yield* savedOptions(settings), id);
      if (own) return own;
      const mods = yield* readMods(projectId, sendCatalogRead);
      return find(systemPromptOptions([], mods, getMainIntl()), id) ?? (yield* gone());
    }),
  };
};

export const live = Layer.effect(
  SystemPrompts,
  Effect.gen(function* () {
    return SystemPrompts.of(
      make({ catalog: yield* PluginCatalogSource, settings: yield* ApplicationSettings }),
    );
  }),
);

/** A launch as Main keeps and delivers it: with the words of the system prompt the window named. */
const withPrompt = (
  { systemPromptId, ...launch }: AgentRuntimeLaunchRequest,
  resolve: (id: string) => Effect.Effect<ChatSystemPrompt, SystemPromptUnavailable>,
): Effect.Effect<AgentRuntimeLaunch, SystemPromptUnavailable> =>
  systemPromptId === undefined
    ? Effect.succeed(launch)
    : resolve(systemPromptId).pipe(Effect.map((systemPrompt) => ({ ...launch, systemPrompt })));

export const resolveLaunch =
  (prompts: Pick<SystemPromptsService, "resolve">) => (request: AgentRuntimeLaunchRequest) =>
    withPrompt(request, (id) => prompts.resolve(id, request.projectId));

/** A team Space's host has none of this computer's Mods, so only the person's own reach it. */
export const resolveHostedLaunch = (settings: Settings) => (request: AgentRuntimeLaunchRequest) =>
  withPrompt(request, (id) =>
    savedOptions(settings).pipe(
      Effect.flatMap((saved) => {
        const own = find(saved, id);
        return own ? Effect.succeed(own) : gone();
      }),
    ),
  );
