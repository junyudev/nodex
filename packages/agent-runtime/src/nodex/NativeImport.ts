import { Buffer } from "node:buffer";
import * as nodePath from "node:path";
import type { ThreadItemEntry } from "@nodex/codex-app-server-protocol/v2";
import {
  CommandId,
  EventId,
  MessageId,
  ModelSelection,
  getProviderAttachmentLimitError,
  ProviderInteractionMode,
  RuntimeMode,
  NARROWEST_RUNTIME_MODE,
  OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2UnavailableImage,
  type UploadChatImageAttachment,
  ProjectId,
  type ProviderInstanceId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { ThreadCommandExecutor } from "../orchestration-v2/ThreadCommandExecutor.ts";
import { persistChatAttachments } from "../assets/PersistChatAttachments.ts";
import { importChatAttachments } from "../assets/ImportChatAttachments.ts";
import { projectCodexPictureItem } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { keepViewedImage } from "../orchestration-v2/viewedImageCopy.ts";
import { stripUnservedToolOutputImageBytes } from "../orchestration-v2/toolOutputImageBytes.ts";
import { toolReadImagePath } from "@nodex/runtime-shared/filePreview";
import { parseBase64DataUrl } from "../imageMime.ts";
import { RENDERABLE_IMAGE_SIGNATURE_BYTES, renderableImageType } from "../renderableImage.ts";
import { nativeSessionMediaResources } from "./NativeAttachmentResource.ts";
import { localMarkdownImagePaths } from "./MarkdownImages.ts";
import { resolveMarkdownImagePath } from "./MarkdownImagePaths.ts";
import * as Base64 from "effect/encoding/Base64";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import { field } from "../orchestration-v2/unknownField.ts";
import { importHistoryEvents, importIdentity } from "./NativeImportHistory.ts";
import {
  nativeHistoryPageBytes,
  nativeReadPath,
  type NativeImportBoundary,
  type NativeImportHistoryEntry,
  type frozenNativeImportSource,
} from "./NativeImportSource.ts";
import { openCodexImportSource } from "./CodexImportSource.ts";
import { openClaudeImportSource } from "./ClaudeImportSource.ts";
import type { ImportedClaudeWorkflow } from "./ClaudeImportWorkflow.ts";
import { importClaudeWorkflowProjection } from "./NativeImportWorkflowProjection.ts";
import {
  AGENT_RUNTIME_NATIVE_IMPORT_MAX_TIMEOUT_MS,
  NATIVE_THREAD_IMPORT_OPERATION_PREFIX,
  NATIVE_IMPORT_HISTORY_PAGE_BYTES,
} from "./NativeImportLimits.ts";

const NativeSessionId = Schema.String.check(Schema.isUUID());
const NativeImportFields = {
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.NonEmptyString,
  sourceHome: Schema.NonEmptyString,
  sourceNativeThreadId: NativeSessionId,
  modelSelection: ModelSelection,
  cwd: Schema.NonEmptyString,
  interactionMode: Schema.optional(ProviderInteractionMode),
  /** The chat's mode, which its caller states; an import that omits it never widens access. */
  runtimeMode: Schema.optional(RuntimeMode),
  sideChatCapture: Schema.optional(Schema.Literal(true)),
};
export const NativeImportInput = Schema.Union([
  Schema.Struct({
    ...NativeImportFields,
    backendKind: Schema.Literals(["codex", "claude"]),
  }),
  Schema.Struct({
    ...NativeImportFields,
    backendKind: Schema.Literal("antigravity"),
    sourceCwd: Schema.NonEmptyString.check(
      Schema.isMaxLength(4096),
      Schema.makeFilter((cwd) => nodePath.isAbsolute(cwd), { expected: "an absolute source cwd" }),
    ),
    sourceUpdatedAt: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  }),
]);
export const NativeImportsFindInput = Schema.Struct({
  backendKind: Schema.Literals(["codex", "claude", "antigravity"]),
  sourceHome: Schema.NonEmptyString,
  nativeThreadIds: Schema.Array(NativeSessionId).check(Schema.isMaxLength(100)),
});

export const makeFind = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return Effect.fn("NativeImport.find")(function* (input: typeof NativeImportsFindInput.Type) {
    if (input.nativeThreadIds.length === 0) return { imports: [] };
    const rows = yield* sql<{
      readonly source_native_thread_id: string;
      readonly thread_id: string;
    }>`
      SELECT imports.source_native_thread_id, imports.thread_id FROM orchestration_v2_native_imports imports
      JOIN orchestration_v2_projection_threads threads ON threads.thread_id = imports.thread_id
      WHERE imports.backend_kind = ${input.backendKind} AND imports.source_home = ${input.sourceHome}
        AND ${sql.in("imports.source_native_thread_id", input.nativeThreadIds)}
        AND imports.phase = 'complete' AND threads.deleted_at IS NULL
      ORDER BY imports.created_at ASC`;
    return {
      imports: rows.map((row) => ({
        sourceNativeThreadId: row.source_native_thread_id,
        threadId: row.thread_id,
      })),
    };
  });
});
type Input = typeof NativeImportInput.Type;
type Journal = {
  readonly command_id: string;
  readonly request_json: string;
  readonly phase: "prepared" | "history" | "complete";
  readonly boundary_item_id: string | null;
  readonly boundary_turn_id: string | null;
  readonly history_mode: NativeImportBoundary["historyMode"] | null;
  readonly source_cwd: string | null;
  readonly source_revision: string | null;
  readonly history_cursor: string | null;
  readonly item_count: number;
};
const fail = (message: string) => Effect.fail(new Error(message));
const requestCodec = Schema.toCodecJson(NativeImportInput);
const encodeRequest = Schema.encodeSync(requestCodec);
const decodeRequest = Schema.decodeUnknownSync(requestCodec);
/** Replays an Antigravity conversation into a frozen source; the Agent's instance owns how it is read. */
export type OpenAntigravityImportSource = (input: {
  readonly modelSelection: { readonly instanceId: ProviderInstanceId };
  readonly sourceHome: string;
  readonly sourceNativeThreadId: string;
  readonly sourceCwd: string;
}) => Effect.Effect<ReturnType<typeof frozenNativeImportSource>, Error>;

export const make = Effect.fn("NativeImport.make")(function* (
  openAntigravitySource?: OpenAntigravityImportSource,
) {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* ProjectionStoreV2;
  const sink = yield* EventSinkV2;
  const sessions = yield* ProviderSessionManagerV2;
  const registry = yield* ProviderAdapterRegistryV2;
  const commands = yield* ThreadCommandExecutor;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const keepPicture = keepViewedImage({
    attachmentsDir: config.attachmentsDir,
    fileSystem: fs,
    path,
  });
  const read = (threadId: ThreadId) => sql<Journal>`
    SELECT command_id, request_json, phase, boundary_item_id, boundary_turn_id, history_mode, source_cwd, source_revision,
      history_cursor, item_count FROM orchestration_v2_native_imports WHERE thread_id = ${threadId}`;

  const run = Effect.fn("NativeImport.run")(function* (requested: Input) {
    const existing = (yield* read(requested.threadId))[0];
    const input = existing ? decodeRequest(JSON.parse(existing.request_json)) : requested;
    if (
      existing &&
      (existing.command_id !== requested.commandId ||
        input.sourceNativeThreadId !== requested.sourceNativeThreadId ||
        input.backendKind !== requested.backendKind ||
        input.sourceHome !== requested.sourceHome ||
        (input.backendKind === "antigravity" &&
          (requested.backendKind !== "antigravity" ||
            input.sourceCwd !== requested.sourceCwd ||
            input.modelSelection.instanceId !== requested.modelSelection.instanceId)) ||
        input.projectId !== requested.projectId ||
        input.cwd !== requested.cwd ||
        (input.interactionMode ?? "default") !== (requested.interactionMode ?? "default"))
    )
      return yield* fail("This import identity already belongs to another request.");
    const previousThread = existing ? yield* store.getThread(input.threadId) : null;
    if (previousThread?.deletedAt)
      return yield* fail("The unfinished chat for this import was deleted.");
    if (existing?.phase === "complete") return { threadId: input.threadId };
    if (!nodePath.isAbsolute(input.cwd))
      return yield* fail("Choose an absolute working directory.");
    const directory = yield* fs.stat(input.cwd);
    if (directory.type !== "Directory")
      return yield* fail("The working directory is no longer available. Choose another folder.");
    const requestJson = JSON.stringify(encodeRequest(input));
    const adapter = yield* registry.get(input.modelSelection.instanceId);
    const expectedDriver = {
      codex: "codex",
      claude: "claudeAgent",
      antigravity: "antigravity",
    } as const;
    if (adapter.driver !== expectedDriver[input.backendKind])
      return yield* fail("The destination Agent must match the source conversation.");
    if (
      !nodePath.isAbsolute(input.sourceHome) ||
      nodePath.normalize(input.sourceHome) !== input.sourceHome
    )
      return yield* fail("Import requires an absolute captured source home.");
    const now = yield* DateTime.now;
    const operationId = `${NATIVE_THREAD_IMPORT_OPERATION_PREFIX}${input.commandId}`;
    if (!existing) {
      const destination = yield* sql`SELECT thread_id FROM orchestration_v2_projection_threads
        WHERE thread_id = ${input.threadId} LIMIT 1`;
      if (destination.length > 0)
        return yield* fail("The import destination already contains a conversation.");
      const thread: OrchestrationV2AppThread = {
        createdBy: "user",
        creationSource: "web",
        id: input.threadId,
        projectId: input.projectId,
        title: input.title,
        providerInstanceId: input.modelSelection.instanceId,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode ?? NARROWEST_RUNTIME_MODE,
        interactionMode: input.interactionMode ?? "default",
        branch: null,
        worktreePath: input.cwd,
        activeProviderThreadId: null,
        historyOrigin: "native_import",
        ...(input.sideChatCapture
          ? {
              sideChat: {
                sourceThreadId: ThreadId.make(input.sourceNativeThreadId),
                sourceRunId: null,
                nativeFork: false,
              },
            }
          : {}),
        executionHandoff: { operationId, recoveryRequired: true },
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: input.threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO orchestration_v2_native_imports
          (thread_id, command_id, request_json, backend_kind, source_home, source_native_thread_id, phase, created_at, updated_at)
          VALUES (${input.threadId}, ${input.commandId}, ${requestJson}, ${input.backendKind}, ${input.sourceHome}, ${input.sourceNativeThreadId}, 'prepared',
            ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)})`;
          yield* sink.write({
            events: [
              {
                id: EventId.make(`native-import:admit:${importIdentity(input.commandId)}`),
                type: "thread.created",
                threadId: input.threadId,
                occurredAt: now,
                payload: thread,
              },
            ],
          });
        }),
      );
    }
    let journal = (yield* read(input.threadId))[0]!;
    const current = yield* store.getThread(input.threadId);
    if (current.deletedAt !== null)
      return yield* fail("The unfinished chat for this import was deleted.");
    if (journal.phase === "complete") return { threadId: input.threadId };
    if (current.executionHandoff?.operationId !== operationId)
      return yield* fail("The import no longer owns its destination conversation.");
    const source = yield* input.backendKind === "antigravity"
      ? (openAntigravitySource?.(input) ?? fail("Antigravity conversation replay is unavailable."))
      : input.backendKind === "codex"
        ? openCodexImportSource(input)
        : openClaudeImportSource(input);
    if (journal.phase === "prepared") {
      const captured = yield* source.capture();
      yield* sql`UPDATE orchestration_v2_native_imports SET phase = 'history',
        boundary_item_id = ${captured.boundaryItemId}, boundary_turn_id = ${captured.boundaryTurnId},
        history_mode = ${captured.historyMode}, source_cwd = ${captured.sourceCwd}, source_revision = ${captured.sourceRevision} WHERE thread_id = ${input.threadId}`;
      journal = (yield* read(input.threadId))[0]!;
    }
    if (journal.source_cwd === null)
      return yield* fail("The original conversation’s history folder is no longer available.");
    // A replay without times dates its history at the conversation's last activity, not at import.
    const replayDate =
      input.backendKind === "antigravity" && input.sourceUpdatedAt !== undefined
        ? DateTime.makeUnsafe(input.sourceUpdatedAt)
        : now;
    let cursor = journal.history_cursor;
    let ordinal = journal.item_count;
    const seen = new Set<string>();
    const boundary = {
      boundaryItemId: journal.boundary_item_id,
      boundaryTurnId: journal.boundary_turn_id,
      historyMode: journal.history_mode!,
      sourceCwd: journal.source_cwd,
      sourceRevision: journal.source_revision,
    };
    do {
      const nativePage = yield* source.page(boundary, cursor);
      const entries: readonly NativeImportHistoryEntry[] = nativePage.data;
      const boundaryIndex = entries.findIndex(
        (entry) =>
          entry.item.id === journal.boundary_item_id && entry.turnId === journal.boundary_turn_id,
      );
      if (journal.boundary_item_id !== null && nativePage.nextCursor === null && boundaryIndex < 0)
        return yield* fail("The source conversation changed while its history was being copied.");
      const page = {
        data: boundaryIndex < 0 ? entries : entries.slice(0, boundaryIndex + 1),
        nextCursor: boundaryIndex >= 0 ? null : nativePage.nextCursor,
      };
      if (page.nextCursor !== null && (page.nextCursor === cursor || seen.has(page.nextCursor)))
        return yield* fail("Import history repeated a continuation cursor.");
      if (page.nextCursor !== null) seen.add(page.nextCursor);
      if (nativeHistoryPageBytes(page.data, false) > NATIVE_IMPORT_HISTORY_PAGE_BYTES)
        return yield* fail("Part of this conversation is too large to import.");
      let events: OrchestrationV2DomainEvent[] = [];
      const writes: (
        | { readonly events: readonly OrchestrationV2DomainEvent[] }
        | {
            readonly itemId: string;
            readonly workflow: ImportedClaudeWorkflow;
            readonly ordinal: number;
          }
      )[] = [];
      for (const entry of page.data) {
        ordinal++;
        if (entry.workflow !== undefined) {
          if (events.length > 0) writes.push({ events });
          events = [];
          writes.push({ itemId: entry.item.id, workflow: entry.workflow, ordinal });
          continue;
        }
        const { attachments, unavailableImages, importedImageLinks } = yield* persistImages(
          input,
          entry,
          journal.source_cwd,
        );
        const history = importHistoryEvents({
          threadId: input.threadId,
          driver: adapter.driver,
          entry,
          ordinal,
          fallbackAt: replayDate,
          attachments,
          unavailableImages,
          importedImageLinks,
        });
        const pictureSource =
          entry.item.type === "imageView" || entry.item.type === "imageGeneration"
            ? projectCodexPictureItem(entry.item).source
            : undefined;
        for (const event of history) {
          if (event.type !== "turn-item.updated") {
            events.push(event);
            continue;
          }
          const item = yield* keepPicture(event.payload, pictureSource, journal.source_cwd);
          // The provider's inline read image was only needed to make the owned copy.
          const payload =
            item.type === "dynamic_tool" && item.viewedImagePath && Array.isArray(item.output)
              ? {
                  ...item,
                  output: item.output.filter(
                    (block: unknown) => field(block, "type") !== "inputImage",
                  ),
                }
              : item;
          events.push({ ...event, payload: stripUnservedToolOutputImageBytes(payload) });
        }
      }
      if (events.length > 0) writes.push({ events });
      const completed = page.nextCursor === null;
      if (completed) yield* source.close;
      const completedAt = yield* DateTime.now;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          // The event sink assigns transcript positions in write order.
          for (const write of writes) {
            if ("events" in write) {
              yield* sink.write(write);
              continue;
            }
            yield* importClaudeWorkflowProjection({
              ...write,
              sink,
              parent: current,
              fallbackAt: replayDate,
              configDir: input.sourceHome,
            });
          }
          yield* sql`UPDATE orchestration_v2_native_imports SET
          history_cursor = ${page.nextCursor}, item_count = ${ordinal},
          updated_at = ${DateTime.formatIso(completedAt)} WHERE thread_id = ${input.threadId}`;
          if (!completed) return;
          const thread = yield* store.getThread(input.threadId);
          const completion = yield* sink.commitCommand({
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: "thread.import-native",
            acceptedAt: completedAt,
            effects: [],
            events: [
              {
                id: EventId.make(`native-import:complete:${importIdentity(input.commandId)}`),
                type: "thread.metadata-updated",
                threadId: input.threadId,
                occurredAt: completedAt,
                payload: { ...thread, executionHandoff: null, updatedAt: completedAt },
              },
            ],
          });
          if (
            completion.receipt.threadId !== input.threadId ||
            completion.receipt.commandType !== "thread.import-native" ||
            completion.receipt.status !== "accepted" ||
            !completion.committed
          )
            return yield* fail("The import command identity already belongs to another operation.");
          yield* sql`UPDATE orchestration_v2_native_imports SET phase = 'complete'
          WHERE thread_id = ${input.threadId}`;
        }),
      );
      cursor = page.nextCursor;
      yield* Effect.yieldNow;
    } while (cursor !== null);
    return { threadId: input.threadId };
  });
  return (input: Input) =>
    commands
      .withLock(input.threadId, Effect.scoped(run(input)))
      .pipe(
        Effect.timeout(AGENT_RUNTIME_NATIVE_IMPORT_MAX_TIMEOUT_MS),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ServerConfig, config),
        Effect.provideService(EventSinkV2, sink),
        Effect.provideService(ProviderSessionManagerV2, sessions),
      );
});

/** The captured source owns these locators; unresolved provider identities never become files. */
const persistAdditionalMedia = Effect.fn("NativeImport.persistMedia")(function* (
  input: Input,
  entry: ThreadItemEntry,
  sourceCwd: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { item } = entry;
  if (item.type === "imageView" || item.type === "imageGeneration") return [];
  const imageRead =
    input.backendKind !== "codex" && toolReadImagePath(nativeReadPath(item)) !== undefined;
  // Tool-result images are served by their result block; image reads copy their own bytes.
  const media = nativeSessionMediaResources(item).filter((resource) =>
    item.type === "userMessage" || item.type === "mcpToolCall" || imageRead
      ? resource.media === "audio"
      : true,
  );
  if (!media.length) return [];
  const resources = yield* Effect.forEach(
    media,
    (item) =>
      Effect.gen(function* () {
        const resource = item.resource;
        if (!resource)
          return yield* fail(
            `resource_unavailable: Native media ${entry.item.id}/${item.id} has no producer byte export.`,
          );
        const maximum = item.media === "image" ? 10 * 1024 * 1024 : 50 * 1024 * 1024;
        if (resource.source.startsWith("data:")) {
          const data = parseBase64DataUrl(resource.source);
          if (!data || !data.mimeType.startsWith(`${item.media}/`))
            return yield* fail("A Native media payload is invalid.");
          const bytes = yield* Effect.fromResult(Base64.decode(data.base64));
          if (bytes.byteLength === 0 || bytes.byteLength > maximum)
            return yield* fail("A Native media payload exceeds its byte budget.");
          const source = yield* fs.makeTempFileScoped({ prefix: "nodex-native-media-" });
          yield* fs.writeFile(source, bytes);
          return {
            name: resource.name,
            source,
            mimeType: data.mimeType,
            sizeBytes: bytes.byteLength,
          };
        }
        if (
          /^[a-z][a-z0-9+.-]*:/iu.test(resource.source) &&
          !resource.source.startsWith("file:") &&
          !/^[a-z]:[\\/]/iu.test(resource.source)
        )
          return yield* fail(
            `resource_unavailable: Native media ${entry.item.id}/${item.id} has no producer byte export.`,
          );
        const source = yield* Effect.try(() =>
          resolveMarkdownImagePath(
            resource.source,
            sourceCwd,
            path.sep === "\\" ? "win32" : "posix",
          ),
        );
        const info = yield* fs.stat(source);
        if (info.type !== "File" || info.size < 1 || info.size > maximum)
          return yield* fail("A Native media file is unavailable or exceeds its byte budget.");
        const mimeType =
          resource.mimeType ??
          Option.getOrElse(Mime.getType(source), () =>
            item.media === "image" ? "image/png" : "application/octet-stream",
          );
        return { name: resource.name, source, mimeType, sizeBytes: Number(info.size) };
      }),
    { concurrency: 1 },
  );
  return yield* importChatAttachments({
    threadId: input.threadId,
    messageId: MessageId.make(
      `native-import:${importIdentity(input.threadId, entry.turnId, entry.item.id)}:media`,
    ),
    attachments: resources,
  });
}, Effect.scoped);

const IMPORTED_IMAGE_BYTES = 10 * 1024 * 1024;

const persistImages = Effect.fn("NativeImport.persistImages")(function* (
  input: Input,
  entry: ThreadItemEntry,
  sourceCwd: string,
) {
  const path = yield* Path.Path;
  const pathStyle = path.sep === "\\" ? "win32" : "posix";
  const assistantImages = entry.item.type === "agentMessage";
  const content =
    entry.item.type === "userMessage"
      ? entry.item.content
      : entry.item.type === "agentMessage"
        ? localMarkdownImagePaths(entry.item.text, pathStyle).map((path) => ({
            type: "localImage" as const,
            path,
          }))
        : [];
  const fs = yield* FileSystem.FileSystem;
  const images: UploadChatImageAttachment[] = [];
  const unavailableImages: OrchestrationV2UnavailableImage[] = [];
  const links: Array<{ sourcePath: string; imageIndex: number | null }> = [];
  for (const part of content) {
    if (part.type === "image" && "url" in part && part.url.startsWith("data:image/")) {
      const mimeType = part.url.slice(5, part.url.indexOf(";"));
      images.push({
        type: "image",
        name: `image-${images.length + 1}`,
        mimeType,
        sizeBytes: Buffer.from(part.url.slice(part.url.indexOf(",") + 1), "base64").byteLength,
        dataUrl: part.url,
      });
      continue;
    }
    if (part.type === "image")
      return yield* fail(
        `resource_unavailable: Native media ${entry.item.id} has no producer byte export.`,
      );
    if (part.type !== "localImage") continue;
    // Historical locators belong to the source directory, including when it has disappeared.
    // The new execution directory must never supply an unrelated same-name image.
    const sourcePath = assistantImages
      ? yield* Effect.try({
          try: () => resolveMarkdownImagePath(part.path, sourceCwd, pathStyle),
          catch: (cause) =>
            cause instanceof Error
              ? cause
              : new Error(
                  "A reply in this conversation links an image with an invalid local path.",
                ),
        })
      : path.resolve(sourceCwd, part.path);
    const name = path.basename(sourcePath) || "Image";
    const info = yield* fs
      .stat(sourcePath)
      .pipe(
        Effect.catch((cause) =>
          cause.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(cause),
        ),
      );
    // A reply's Markdown shows whatever its address names. Only a picture is copied; a video, a
    // picture too large to keep or any other file stays as the reply wrote it.
    if (assistantImages && info !== null && info.type !== "File") continue;
    if (info !== null && info.size > IMPORTED_IMAGE_BYTES) {
      if (assistantImages) continue;
      return yield* fail(
        "An image in this conversation is larger than 10 MB and cannot be imported.",
      );
    }
    const bytes =
      info === null
        ? null
        : yield* fs
            .readFile(sourcePath)
            .pipe(
              Effect.catch((cause) =>
                cause.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(cause),
              ),
            );
    if (bytes === null) {
      unavailableImages.push({
        name,
        sourcePath: part.path,
        reason: "source_missing",
      });
      if (assistantImages) links.push({ sourcePath: part.path, imageIndex: null });
      continue;
    }
    // The bytes say what a file is; its name may say anything.
    const mimeType =
      bytes.byteLength > IMPORTED_IMAGE_BYTES
        ? null
        : renderableImageType(bytes.subarray(0, RENDERABLE_IMAGE_SIGNATURE_BYTES));
    if (mimeType === null) {
      if (assistantImages) continue;
      return yield* fail(
        bytes.byteLength > IMPORTED_IMAGE_BYTES
          ? "An image in this conversation is larger than 10 MB and cannot be imported."
          : "An image in this conversation uses a format Nodex cannot import.",
      );
    }
    if (assistantImages) links.push({ sourcePath: part.path, imageIndex: images.length });
    images.push({
      type: "image",
      name,
      mimeType,
      sizeBytes: bytes.byteLength,
      dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`,
    });
  }
  const attachments =
    images.length === 0
      ? []
      : yield* persistChatAttachments({
          threadId: input.threadId,
          messageId: MessageId.make(
            `native-import:${importIdentity(input.threadId, entry.turnId, entry.item.id)}`,
          ),
          attachments: images,
        });
  const importedImageLinks = links.map(({ sourcePath, imageIndex }) => ({
    sourcePath,
    attachmentId: imageIndex === null ? null : attachments[imageIndex]!.id,
  }));
  const additional = yield* persistAdditionalMedia(input, entry, sourceCwd);
  const copied = [...attachments, ...additional];
  const limit = getProviderAttachmentLimitError(copied);
  if (limit) return yield* fail(limit);
  return { attachments: copied, unavailableImages, importedImageLinks };
});
