import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type {
  InstructionFileResult,
  InstructionFilesContext,
  InstructionFilesInput,
  InstructionFileSaveResult,
} from "../../shared/instruction-files";
import { localFileWatchHost, type FileWatchHost } from "../file-watch-host";
import {
  discoverInstructionFiles,
  type InstructionFilesScope,
} from "../platform/node/InstructionFileDiscovery";
import {
  InstructionFileError,
  instructionFileFailure,
  readInstructionDocument,
  writeInstructionDocument,
} from "../platform/node/InstructionFilesNode";
import { observeInventoryFiles } from "./InventoryFileWatch";
import type { ProjectRuntimeLifecycleRuntime } from "./ProjectRuntimeLifecycleRuntime";

const unavailable = () =>
  new InstructionFileError("unavailable", "The instruction file is no longer in this inventory.");
const io = <A>(tryIo: () => Promise<A>) =>
  Effect.tryPromise({
    try: tryIo,
    catch: (cause) =>
      cause instanceof InstructionFileError
        ? cause
        : new InstructionFileError("io", "The instruction file operation could not be completed."),
  });
const ok = <A>(value: A) => ({ status: "ok" as const, value });
const asResult = <A>(
  operation: Effect.Effect<A, InstructionFileError>,
): Effect.Effect<InstructionFileResult<A>> =>
  operation.pipe(Effect.match({ onSuccess: ok, onFailure: instructionFileFailure }));

interface Ports {
  readonly resolve: (
    context: InstructionFilesContext,
  ) => Effect.Effect<InstructionFilesScope, InstructionFileError>;
  readonly runInProject?: ProjectRuntimeLifecycleRuntime["Service"]["runExclusive"];
  readonly watchHost?: FileWatchHost;
}

export const makeInstructionFiles = Effect.fn("makeInstructionFiles")(function* (ports: Ports) {
  const mutations = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<void>(1);
  const inventory = (input: InstructionFilesContext) =>
    ports.resolve(input).pipe(Effect.flatMap((scope) => io(() => discoverInstructionFiles(scope))));
  const resolveTarget = Effect.fnUntraced(function* (input: InstructionFilesInput<"readDocument">) {
    const current = yield* inventory(input);
    const target = current.targets.get(input.fileId);
    if (!target) return yield* Effect.fail(unavailable());
    return target;
  });

  return {
    list: (input: InstructionFilesInput<"list">) =>
      asResult(inventory(input).pipe(Effect.map(({ snapshot }) => snapshot))),
    readDocument: (input: InstructionFilesInput<"readDocument">) =>
      asResult(
        resolveTarget(input).pipe(
          Effect.flatMap((target) => io(() => readInstructionDocument(target))),
        ),
      ),
    writeDocument: (
      input: InstructionFilesInput<"writeDocument">,
    ): Effect.Effect<InstructionFileSaveResult> => {
      const write = Effect.gen(function* () {
        const target = yield* resolveTarget(input);
        return yield* io(() =>
          writeInstructionDocument(target, input.baseRevision, input.markdown),
        );
      }).pipe(
        Effect.uninterruptible,
        Effect.tap((result) =>
          result.status === "ok" ? PubSub.publish(changes, undefined) : Effect.void,
        ),
      );
      const serialized = mutations.withPermit(write);
      return (ports.runInProject?.(input.projectId, serialized) ?? serialized).pipe(
        Effect.catch((cause) => Effect.succeed(instructionFileFailure(cause))),
      );
    },
    watch: (input: InstructionFilesInput<"watchStart">) =>
      observeInventoryFiles(
        // Every read is fresh: the files are few and read directly, so nothing is cached.
        () => inventory(input).pipe(Effect.map(({ watched }) => watched)),
        Stream.fromPubSub(changes),
        ports.watchHost ?? localFileWatchHost,
      ),
  };
});

export class InstructionFiles extends Context.Service<
  InstructionFiles,
  Effect.Success<ReturnType<typeof makeInstructionFiles>>
>()("nodex/main/host-runtime/InstructionFiles") {}
