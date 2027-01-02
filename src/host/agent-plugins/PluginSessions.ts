import type { AgentPluginLayout } from "../../shared/agent-plugins/types";
import { nativePluginLayoutForBackend } from "../../shared/agents/claude-plugins";
import { join, posix } from "node:path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as RcMap from "effect/RcMap";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type {
  SessionPlugins,
  SessionPluginsRequest,
} from "../../shared/agent-plugins/session-plugins";
import {
  DEFAULT_PLUGIN_MCP_LEASE_LIFETIME_MS,
  type PluginMcpBrokerService,
} from "./broker/contract";
import {
  includesProject,
  pluginRevision,
  runnableServer,
  type CatalogPlugin,
  type PluginCatalogSnapshot,
} from "./PluginCatalog";
import type { SkillProjectionStore } from "./SkillProjection";
import { PluginSessionPreparationError } from "./PluginSessionPreparationError";
import type { PluginCatalogCache } from "./PluginCatalogCache";

// Rotate before the broker's lease limit, measured by the same monotonic clock.
const renewAfterNs = BigInt(DEFAULT_PLUGIN_MCP_LEASE_LIFETIME_MS - 60_000) * 1_000_000n;
// A reply waits briefly for a reread in progress, then starts with the plugins already read.
const replyCatalogWait = { maxWait: "5 seconds" } as const;
// A Codex thread needs current out-of-scope overrides; answer within the Runtime's 30 s deadline.
const codexCatalogWait = { maxWait: "20 seconds", freshOnly: true } as const;

/** Whether a Session gets this plugin: in scope for its Project, and not ruled out by its chat. */
const delivers =
  ({ projectId, onlyPluginIds }: SessionPluginsRequest) =>
  ({ id, scope }: CatalogPlugin) =>
    includesProject(scope, projectId) && (onlyPluginIds?.includes(id) ?? true);

type Attachment = { projectId: string | null } & (
  | { revision: null }
  | { revision: string; scope: Scope.Closeable; renewAt: bigint }
);

export const makePluginSessions = Effect.fn("PluginSessions.make")(function* (input: {
  readonly home: string;
  readonly spaceId: string;
  readonly catalog: PluginCatalogCache;
  readonly skillProjections: SkillProjectionStore;
  readonly broker: Pick<PluginMcpBrokerService, "openLease" | "openSkillCatalog" | "revokeLease">;
}) {
  const owner = yield* Effect.scope;
  const lanes = yield* RcMap.make({ lookup: (_id: string) => Semaphore.make(1) });
  const attachments = new Map<string, Attachment>();

  const serial = <A, E>(id: string, operation: Effect.Effect<A, E>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const lane = yield* RcMap.get(lanes, id);
        return yield* lane.withPermit(operation);
      }),
    );
  const release = (id: string) =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        const attachment = attachments.get(id);
        attachments.delete(id);
        return attachment && attachment.revision !== null
          ? Scope.close(attachment.scope, Exit.void)
          : Effect.void;
      }),
    );
  const revision = (id: string) =>
    serial(
      id,
      Effect.gen(function* () {
        const attachment = attachments.get(id);
        if (!attachment) return null;
        yield* input.catalog.read(attachment.projectId, replyCatalogWait);
        const next = input.catalog.latestRevision(attachment.projectId) ?? attachment.revision;
        if (attachment.revision === null) return next;
        const now = yield* Clock.monotonicTimeNanos;
        if (next === attachment.revision && now < attachment.renewAt) return next;
        yield* release(id);
        return next === attachment.revision ? null : next;
      }),
    );
  yield* input.catalog.published.pipe(
    Stream.runForEach(({ projectId, revision: next }) =>
      Effect.gen(function* () {
        if (next === null) return;
        for (const [id, attachment] of [...attachments]) {
          if (attachment.projectId !== projectId || attachment.revision === null) continue;
          yield* serial(
            id,
            Effect.suspend(() => {
              const current = input.catalog.latestRevision(projectId);
              return attachments.get(id) === attachment &&
                current !== null &&
                attachment.revision !== current
                ? release(id)
                : Effect.void;
            }),
          ).pipe(Effect.forkIn(owner));
        }
      }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );

  const openPluginServers = Effect.fnUntraced(function* (
    id: string,
    request: SessionPluginsRequest,
    plugin: CatalogPlugin,
  ) {
    if (!plugin.root || !plugin.package) return [];
    const installation = {
      packageRoot: plugin.root,
      dataRoot: join(input.home, "plugin-data", pluginRevision(plugin.id)),
      generation: plugin.package.digest,
      servers: plugin.package.mcpServers.filter(runnableServer),
    };
    const project = { spaceId: input.spaceId, projectId: request.projectId ?? "" };
    return yield* Effect.forEach(
      installation.servers,
      Effect.fnUntraced(function* (server) {
        const lease = yield* Effect.acquireRelease(
          input.broker.openLease(
            {
              pluginId: plugin.id,
              generation: installation.generation,
              serverKey: server.key,
              project,
              principal: { kind: "agent-session", id },
            },
            installation,
            { approval: () => Effect.succeed("allow") },
          ),
          (lease) => input.broker.revokeLease(lease.id),
        );
        const suffix = pluginRevision([plugin.id, server.key]).slice(0, 16);
        const label = server.key
          .toLowerCase()
          .replace(/[^a-z0-9]+/gu, "-")
          .slice(0, 20);
        return {
          pluginId: plugin.id,
          serverKey: server.key,
          name: `nodex-${label}-${suffix}`,
          url: lease.url,
          bearerToken: lease.bearerToken,
        };
      }),
    );
  });

  const acquireProjection = (
    plugins: readonly CatalogPlugin[],
    nativeLayout: AgentPluginLayout | null,
  ) =>
    input.skillProjections
      .acquire(plugins, nativeLayout)
      .pipe(
        Effect.mapError(
          () => new PluginSessionPreparationError("Could not prepare the Session’s plugins."),
        ),
      );

  const prepare = Effect.fnUntraced(function* (
    id: string,
    request: SessionPluginsRequest,
    { revision, entries }: PluginCatalogSnapshot,
    base: SessionPlugins,
  ) {
    const eligible = entries.filter(delivers(request));
    // Package copies are shared by Sessions with the same delivery;
    // MCP servers are leased per Session. A component that cannot be prepared is left out.
    const projection = yield* acquireProjection(
      eligible,
      nativePluginLayoutForBackend(request.backend),
    );
    const sessionScope = yield* Effect.scope;
    const servers = yield* Effect.forEach(
      eligible,
      Effect.fnUntraced(function* (plugin) {
        const scope = yield* Scope.fork(sessionScope);
        return yield* openPluginServers(id, request, plugin).pipe(
          Scope.provide(scope),
          Effect.catch((error) =>
            Scope.close(scope, Exit.fail(error)).pipe(
              Effect.andThen(Effect.logWarning("Left a plugin's MCP servers out of the Session")),
              Effect.annotateLogs({ pluginId: plugin.id }),
              Effect.as([]),
            ),
          ),
        );
      }),
    ).pipe(Effect.map((perPlugin) => perPlugin.flat()));
    const skills = projection ? [...projection.plugins.values()].flatMap((p) => p.skills) : [];
    const claudePlugins = projection
      ? [...projection.plugins].flatMap(([pluginId, { directory, claudeName }]) =>
          claudeName === null
            ? []
            : [{ pluginId, name: claudeName, root: join(projection.root, directory) }],
        )
      : [];
    const catalogEntries = projection
      ? Array.from(
          projection.plugins,
          ([id, plugin]) =>
            [
              id,
              {
                packageRoot: join(projection.root, plugin.directory),
                servers: [],
                generation: revision,
                dataRoot: "",
                skills: plugin.skills.map(({ alias, directory, description }) => ({
                  name: alias,
                  directory: posix.relative(plugin.directory, directory) || ".",
                  description,
                  valid: true,
                  diagnostics: [],
                })),
              },
            ] as const,
        )
      : [];
    const skillCatalog =
      request.backend === "acp" && catalogEntries.length
        ? yield* Effect.acquireRelease(
            input.broker
              .openSkillCatalog(catalogEntries)
              .pipe(
                Effect.mapError(
                  () =>
                    new PluginSessionPreparationError(
                      "Could not prepare the Session’s plugin Skill catalog.",
                    ),
                ),
              ),
            (lease) => input.broker.revokeLease(lease.id),
          )
        : null;
    return {
      ...base,
      skillsRoot: projection && skills.length ? projection.root : null,
      skills,
      claudePlugins,
      mcpServers: servers,
      pluginIds: eligible
        .filter(
          ({ id: pluginId }) =>
            projection?.plugins.has(pluginId) ||
            servers.some((server) => server.pluginId === pluginId),
        )
        .map(({ id: pluginId }) => pluginId),
      ...(skillCatalog
        ? {
            skillCatalog: {
              name: "nodex_plugin_skills",
              url: skillCatalog.url,
              bearerToken: skillCatalog.bearerToken,
            },
          }
        : {}),
    };
  });

  const emptyPlugins = (revision: string): SessionPlugins => ({
    revision,
    skillsRoot: null,
    skills: [],
    claudePlugins: [],
    mcpServers: [],
    pluginIds: [],
    codexDisabledPluginIds: [],
  });
  // Codex loads plugins natively; its thread only needs the ones it does not get.
  const codexOverrides = Effect.fnUntraced(function* (request: SessionPluginsRequest) {
    const snapshot = yield* input.catalog.read(request.projectId, codexCatalogWait);
    if (!snapshot)
      return yield* new PluginSessionPreparationError(
        "Could not read the installed plugins for this Session.",
      );
    const delivered = delivers(request);
    return {
      ...emptyPlugins(snapshot.revision),
      codexDisabledPluginIds: snapshot.entries
        .filter((plugin) => !delivered(plugin))
        .map(({ id }) => id),
    };
  });

  const open = (id: string, request: SessionPluginsRequest) =>
    serial(
      id,
      Effect.gen(function* () {
        const { backend, projectId } = request;
        yield* release(id);
        if (backend === "codex") return yield* codexOverrides(request);
        // Nothing to prepare, and nothing a later change to the installed plugins can add.
        if (request.onlyPluginIds?.length === 0) return null;
        const snapshot = yield* input.catalog.read(projectId, replyCatalogWait);
        if (!snapshot) {
          attachments.set(id, { projectId, revision: null });
          return null;
        }
        const base = emptyPlugins(snapshot.revision);
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const scope = yield* Scope.fork(owner);
            const now = yield* Clock.monotonicTimeNanos;
            attachments.set(id, {
              projectId,
              scope,
              revision: snapshot.revision,
              renewAt: now + renewAfterNs,
            });
            const prepared = yield* restore(prepare(id, request, snapshot, base)).pipe(
              Scope.provide(scope),
              Effect.onError(() => release(id)),
            );
            // A newer catalog can finish loading before its publication reaches this Session.
            const current = input.catalog.latestRevision(projectId);
            if (current === null || current === snapshot.revision) return prepared;
            yield* release(id);
            attachments.set(id, { projectId, revision: null });
            return null;
          }),
        );
      }),
    );
  // The caller may stop waiting, but nothing asks again: a close always runs to its end.
  const close = (id: string) => Effect.uninterruptible(serial(id, release(id)));
  return { open, revision, close };
});
