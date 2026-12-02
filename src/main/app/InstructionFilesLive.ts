import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { InstructionFilesContext } from "../../shared/instruction-files";
import { localProjectSourceRoots } from "../../shared/project-sources";
import { CodexGateway } from "../codex-runtime/CodexGateway";
import { InstructionFiles, makeInstructionFiles } from "../host-runtime/InstructionFiles";
import { ProjectRuntimeLifecycleRuntime } from "../host-runtime/ProjectRuntimeLifecycleRuntime";
import type { InstructionFilesScope } from "../platform/node/InstructionFileDiscovery";
import { InstructionFileError } from "../platform/node/InstructionFilesNode";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { makeAgentInstanceHomes } from "./AgentInstanceHomes";
import { MainConfig } from "./MainConfig";

export const live = Layer.effect(
  InstructionFiles,
  Effect.gen(function* () {
    const settings = yield* ApplicationSettings;
    const workspace = yield* ProjectWorkspace;
    const gateway = yield* CodexGateway;
    const config = yield* MainConfig;
    const lifecycle = yield* ProjectRuntimeLifecycleRuntime;
    const resolveHomes = yield* makeAgentInstanceHomes;

    const resolve = Effect.fn("InstructionFiles.resolve")(function* (
      input: InstructionFilesContext,
    ) {
      if (input.hostId !== gateway.localHostId)
        return yield* Effect.fail(
          new InstructionFileError("unavailable", "Instructions are available on the local host."),
        );
      const project =
        input.projectId === null
          ? null
          : yield* workspace.getProject(input.projectId).pipe(Effect.orElseSucceed(() => null));
      if (input.projectId !== null && project?.lifecycle !== "active")
        return yield* Effect.fail(
          new InstructionFileError("unavailable", "The Project is unavailable."),
        );

      const snapshot = yield* settings
        .snapshot()
        .pipe(
          Effect.mapError(
            () => new InstructionFileError("unavailable", "Agent settings are unavailable."),
          ),
        );
      const { instances } = yield* resolveHomes(snapshot).pipe(
        Effect.mapError(
          () => new InstructionFileError("unavailable", "The Codex account is unavailable."),
        ),
      );
      return {
        binding: JSON.stringify([project?.bindingRevision, instances]),
        home: config.homeDirectory,
        instances,
        projectRoots: localProjectSourceRoots(
          (project?.sources ?? []).toSorted((a, b) => a.order - b.order),
        ),
      } satisfies InstructionFilesScope;
    });

    return yield* makeInstructionFiles({
      resolve,
      runInProject: lifecycle.runExclusive,
    });
  }),
);
