import path from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type {
  CodexVisualizationReadInput,
  CodexVisualizationReadResult,
  CodexVisualizationUnavailableReason,
} from "../../shared/types";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";
import { replyViewsFolder } from "../agent-runtime/agent-runtime-folders";
import { areStructurallyEqual } from "../../shared/structural-equality";
import { resolveCodexThreadVisualizationDirectory } from "../codex/codex-dynamic-first-turn-context";
import {
  CodexGateway,
  CodexThreadHostResolver,
  codexGatewayGenerationFence,
} from "../codex-runtime/CodexGateway";
import { MainConfig } from "../app/MainConfig";
import {
  NodeVisualizationFiles,
  type NodeVisualizationRead,
} from "../platform/node/NodeVisualizationFiles";
import { CodexConversationContext } from "./CodexConversationContext";
import { ExecutionHostRuntime } from "./ExecutionHostRuntime";

export const CODEX_VISUALIZATION_MAX_BYTES = 5_000_000;
export const codexVisualizationReadInput = Schema.Struct({
  preserve: Schema.optionalKey(Schema.Boolean),
  hostId: Schema.Trimmed.check(Schema.isMinLength(1)),
  sourceThreadId: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_.%:-]+$/)),
  file: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_192)),
  turnId: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
});

export class CodexVisualizationError extends Schema.TaggedError<CodexVisualizationError>()(
  "CodexVisualizationError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export class CodexVisualizations extends Context.Service<
  CodexVisualizations,
  {
    readonly read: (
      input: CodexVisualizationReadInput,
    ) => Effect.Effect<CodexVisualizationReadResult, CodexVisualizationError>;
    /** The chat whose folder keeps what a reply showed: for a subagent's reply, the one it serves. */
    readonly chatThread: (
      input: Pick<CodexVisualizationReadInput, "hostId" | "sourceThreadId">,
    ) => Effect.Effect<string, CodexVisualizationError>;
  }
>()("nodex/main/codex-application/CodexVisualizations") {}

const invalid = (operation: string) =>
  new CodexVisualizationError({
    operation,
    cause: new Error("Invalid visualization read request"),
  });
const unavailable = (reason: CodexVisualizationUnavailableReason, file: string | null = null) => ({
  contents: null,
  path: file,
  reason,
});
const missing = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  if ("code" in error && error.code === "ENOENT") return true;
  if (error instanceof Error && error.message === "No such file or directory (os error 2)")
    return true;
  return "cause" in error && error.cause !== error ? missing(error.cause) : false;
};
const HTML_FILE = /\.html?$/iu;
type CandidateRead = NodeVisualizationRead | { readonly kind: "missing" | "unreadable" };

/** Where a reply's own files are, read again after the document to prove it still is that reply's. */
interface ReplySource {
  readonly chatThreadId: string;
  /** The Agent chat, or null for a native conversation, whose folder its identity names. */
  readonly agent: {
    readonly sessionId: string;
    readonly nativeThreadId: string | null;
    readonly cwd: string | null;
  } | null;
}

/**
 * An HTML view is read as a reply's pictures are: the file the reply names, on the host that ran its
 * chat. A name alone is looked up in the chat's own folders, then where the chat works. The guest
 * that shows it is isolated, so a file's location is never what makes it safe to show.
 */
export const live: Layer.Layer<
  CodexVisualizations,
  never,
  | CodexConversationContext
  | CodexThreadHostResolver
  | CodexGateway
  | ExecutionHostRuntime
  | NodeVisualizationFiles
  | MainConfig
> = Layer.effect(
  CodexVisualizations,
  Effect.gen(function* () {
    const context = yield* CodexConversationContext;
    const hosts = yield* ExecutionHostRuntime;
    const resolver = yield* CodexThreadHostResolver;
    const gateway = yield* CodexGateway;
    const files = yield* NodeVisualizationFiles;
    const config = yield* MainConfig;
    const agents = yield* Effect.serviceOption(AgentRuntimeApplication);

    const readSource = Effect.fnUntraced(function* (
      input: Pick<CodexVisualizationReadInput, "hostId" | "sourceThreadId">,
    ) {
      const native =
        resolveCodexThreadVisualizationDirectory("/", input.sourceThreadId, path.posix) !== null;
      if (native)
        return (yield* resolver.resolve(input.sourceThreadId)) === input.hostId
          ? ({ chatThreadId: input.sourceThreadId, agent: null } satisfies ReplySource)
          : null;
      if (input.hostId !== "local" || Option.isNone(agents)) return null;
      const source = yield* agents.value.visualizationSource(input.sourceThreadId);
      if (!source) return null;
      const { chatThreadId, ...agent } = source;
      return { chatThreadId, agent } satisfies ReplySource;
    });

    const read = Effect.fn("CodexVisualizations.read")(
      function* (
        raw: CodexVisualizationReadInput,
      ): Effect.fn.Return<CodexVisualizationReadResult, unknown> {
        const input = yield* Schema.decodeUnknownEffect(codexVisualizationReadInput)(raw).pipe(
          Effect.mapError((cause) => new CodexVisualizationError({ operation: "decode", cause })),
        );
        const source = yield* readSource(input);
        if (!source) return yield* invalid("thread-source");
        const host = yield* hosts.resolve(input.hostId);
        const api =
          host.descriptor.kind === "ssh"
            ? path.posix
            : config.platform === "win32"
              ? path.win32
              : path.posix;
        if (!HTML_FILE.test(input.file)) return yield* invalid("file-name");
        // A reply keeps its copy only once it has ended, so one that exists is what it showed.
        const archive = input.turnId
          ? files.archive(config.nodexHome, {
              ...input,
              turnId: input.turnId,
              chatThreadId: source.chatThreadId,
            })
          : null;
        const saved = archive ? yield* archive.read : null;
        if (saved) return saved;

        const local = host.descriptor.kind === "local";
        const connection = local ? null : yield* gateway.connection(input.hostId);
        if (connection && connection.kind !== "ready") return unavailable("host-unavailable");
        const fence = connection ? codexGatewayGenerationFence(connection) : null;

        const candidates: string[] = [];
        if (api.isAbsolute(input.file)) candidates.push(api.normalize(input.file));
        else {
          const nativeThreadId = source.agent ? source.agent.nativeThreadId : input.sourceThreadId;
          const day =
            nativeThreadId &&
            resolveCodexThreadVisualizationDirectory("/", nativeThreadId, path.posix);
          const folders = [
            ...(source.agent ? [replyViewsFolder(config.nodexHome, source.agent.sessionId)] : []),
            ...(day
              ? [...new Set([host.descriptor.codexHome, host.descriptor.managedRoot])].map((root) =>
                  api.join(root, ...path.posix.relative("/", day).split("/")),
                )
              : []),
          ];
          const named = api.basename(input.file) === input.file;
          const cwd = source.agent
            ? source.agent.cwd
            : (yield* context.read(input.sourceThreadId)).cwd;
          candidates.push(
            ...[...(named ? folders : []), ...(cwd ? [cwd] : [])]
              .filter((folder) => api.isAbsolute(folder))
              .map((folder) => api.join(folder, input.file)),
          );
        }

        const readLocal = Effect.fnUntraced(function* (
          file: string,
        ): Effect.fn.Return<CandidateRead, unknown> {
          const target = yield* files.canonicalRoot(file);
          if (!target) return { kind: "missing" };
          if (!HTML_FILE.test(target)) return yield* invalid("file-kind");
          return yield* files.read({
            path: target,
            boundary: api.dirname(target),
            maxBytes: CODEX_VISUALIZATION_MAX_BYTES,
          });
        });
        const readRemote = Effect.fnUntraced(function* (
          file: string,
        ): Effect.fn.Return<CandidateRead, unknown> {
          if (!fence) return yield* invalid("host-lifetime");
          const metadata = yield* gateway.requestOnHost(
            input.hostId,
            "fs/getMetadata",
            { path: file },
            fence,
          );
          if (!metadata.isFile) return yield* invalid("file-kind");
          const response = yield* gateway.requestOnHost(
            input.hostId,
            "fs/readFile",
            { path: file },
            fence,
          );
          const contents = Buffer.from(response.dataBase64, "base64");
          return contents.byteLength <= CODEX_VISUALIZATION_MAX_BYTES
            ? { kind: "read", contents: contents.toString("utf8") }
            : { kind: "too-large" };
        });
        for (const candidate of candidates) {
          const result = yield* (local ? readLocal(candidate) : readRemote(candidate)).pipe(
            Effect.catch((error) =>
              Effect.succeed<CandidateRead>({ kind: missing(error) ? "missing" : "unreadable" }),
            ),
          );
          if (result.kind === "missing") continue;
          const nextConnection = connection ? yield* gateway.connection(input.hostId) : null;
          if (
            (connection &&
              (nextConnection?.kind !== "ready" ||
                nextConnection.generation !== connection.generation)) ||
            !areStructurallyEqual(source, yield* readSource(input)) ||
            !areStructurallyEqual(host.descriptor, (yield* hosts.resolve(input.hostId)).descriptor)
          )
            return yield* invalid("read-lifetime");
          if (result.kind !== "read") return unavailable(result.kind, candidate);
          const document = { contents: result.contents, path: candidate };
          if (!archive || !input.preserve) return document;
          return yield* archive.save(document).pipe(Effect.catch(() => Effect.succeed(document)));
        }
        return unavailable("missing", candidates.at(0) ?? null);
      },
      Effect.mapError((cause) =>
        cause instanceof CodexVisualizationError
          ? cause
          : new CodexVisualizationError({ operation: "read", cause }),
      ),
    );
    const chatThread = Effect.fn("CodexVisualizations.chatThread")(
      function* (input: Pick<CodexVisualizationReadInput, "hostId" | "sourceThreadId">) {
        const source = yield* readSource(input);
        return source ? source.chatThreadId : yield* invalid("thread-source");
      },
      Effect.mapError((cause) =>
        cause instanceof CodexVisualizationError
          ? cause
          : new CodexVisualizationError({ operation: "chat-thread", cause }),
      ),
    );
    return CodexVisualizations.of({ read, chatThread });
  }),
);
