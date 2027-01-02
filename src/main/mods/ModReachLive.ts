import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { PluginMcpBroker } from "../../host/agent-plugins/broker";
import { pluginInstallation } from "../../host/agent-plugins/PluginCatalog";
import { ModBackground } from "../../host/mods/ModBackground";
import type { PluginMcpLeaseScope } from "../../shared/agent-plugins/mcp-lease";
import { isModHostOnlyTool } from "../../shared/mods/manifest";
import { toolValue } from "../../shared/mods/tool-value";
import { MainConfig } from "../app/MainConfig";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { ModNodexTools } from "./ModNodexTools";

const valueOf = (result: unknown) =>
  Effect.try({
    try: () => toolValue(result),
    catch: (error) => ({ message: error instanceof Error ? error.message : String(error) }),
  });

/** Answers what background modules ask for: Nodex tools, and the Mod's own servers. */
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const background = yield* ModBackground;
    const nodexTools = yield* ModNodexTools;
    const broker = yield* PluginMcpBroker;
    const config = yield* MainConfig;
    const { identity } = yield* CoreAuthority;
    yield* background.connect({
      callNodex: ({ mod, projectId, cause }, tool, args) =>
        nodexTools
          .call({ modId: mod.id, projectId, cause }, tool, args)
          .pipe(Effect.flatMap(valueOf)),
      callServer: Effect.fnUntraced(function* ({ mod, projectId }, server, tool, args) {
        const { id, root, digest } = mod;
        const source = pluginInstallation(config.nodexHome, id, root, mod.package);
        if (!source.servers.some(({ key }) => key === server))
          return yield* Effect.fail({ message: `The Mod has no server "${server}".` });
        if (isModHostOnlyTool(mod.manifest, server, tool))
          return yield* Effect.fail({ message: `"${tool}" is reserved for a Mod command.` });
        const scope: PluginMcpLeaseScope = {
          pluginId: id,
          generation: digest,
          serverKey: server,
          project: { spaceId: identity.libraryId, projectId },
          principal: { kind: "interface-view", id: randomUUID() },
        };
        const stillEnabled = background.all.pipe(
          Effect.map((mods) => mods.some((current) => current.digest === digest)),
          Effect.orElseSucceed(() => false),
        );
        const result = yield* Effect.acquireUseRelease(
          broker.openLease(scope, source, {
            authorize: stillEnabled,
            approval: (request) => Effect.succeed(request.tool.name === tool ? "allow" : "deny"),
          }),
          (lease) => broker.callTool(scope, lease, tool, args),
          (lease) => broker.revokeLease(lease.id),
        ).pipe(
          Effect.mapError(() => ({
            message: `The Mod's server "${server}" could not call "${tool}".`,
          })),
        );
        return yield* valueOf(result);
      }),
    });
  }),
);
