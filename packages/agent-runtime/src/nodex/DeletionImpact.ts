import {
  ChatAttachment,
  ThreadId,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@nodex/runtime-contracts";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Mime from "effect/http/Mime";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveOriginalAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import {
  readForks,
  readTree,
  type ConversationThread,
} from "../orchestration-v2/ConversationTree.ts";
import * as HostFiles from "../orchestration-v2/HostFiles.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import type { AgentRuntimeOperations } from "./Interface.ts";

type Impact = AgentRuntimeOperations["thread.deletion-impact"]["output"];
type SentFile = Impact["files"][number];

export const Input = Schema.Struct({ threadId: ThreadId });

const decodeAttachments = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(ChatAttachment)),
);

/**
 * Words the person pasted and the recording behind words they dictated belong to the message and
 * go with it. A file is something they chose to send.
 */
const isSentFile = (attachment: ChatAttachment) =>
  attachment.type === "image" ||
  (attachment.type === "file" &&
    !(
      "source" in attachment &&
      (attachment.source?._tag === "pasted-text" ||
        (attachment.source?._tag === "audio-input" && attachment.source.dictation !== undefined))
    ));

/** What deleting one conversation takes along, and the forks that keep it from being deleted. */
export const read = Effect.fn("DeletionImpact.read")(function* (input: typeof Input.Type) {
  const sql = yield* SqlClient.SqlClient;
  const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;

  /**
   * Follows forks through the chats between them: a deleted one still shows what it was forked
   * from, and a side chat is deleted with its chat. `own` says whether this deletion takes it.
   */
  const deleted = new Set<ThreadId>();
  const forks = new Map<ThreadId, ConversationThread>();
  const visited = new Set<ThreadId>();
  const follow = (threadIds: ReadonlyArray<ThreadId>, own: boolean): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      const tree = (yield* readTree(threadIds))
        .map((thread) => thread.threadId)
        .filter((threadId) => !visited.has(threadId));
      for (const threadId of tree) {
        visited.add(threadId);
        if (own) deleted.add(threadId);
      }
      for (const fork of yield* readForks(tree)) {
        if (visited.has(fork.threadId)) continue;
        if (!fork.deleted && !fork.sideChat) forks.set(fork.threadId, fork);
        yield* follow([fork.threadId], own && fork.sideChat);
      }
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
  yield* follow([input.threadId], true);
  if (deleted.size === 0) return { forks: [], files: [], historyKeptBy: [] } satisfies Impact;
  const threadIds = [...deleted];

  const messages = yield* sql<{ readonly attachments: string }>`
    SELECT json_extract(payload_json, '$.attachments') AS attachments
    FROM orchestration_v2_projection_messages
    WHERE thread_id IN ${sql.in(threadIds)} AND role = 'user'
      AND json_extract(payload_json, '$.createdBy') = 'user'
      AND json_array_length(payload_json, '$.attachments') > 0
    ORDER BY created_at, message_id
  `;
  const files = new Map<string, SentFile>();
  for (const message of messages)
    for (const attachment of yield* decodeAttachments(message.attachments)) {
      if (!isSentFile(attachment) || files.has(attachment.id)) continue;
      const path = resolveOriginalAttachmentPath({ attachmentsDir, attachment });
      if (path === null) continue;
      const stat = Option.getOrUndefined(yield* fileSystem.stat(path).pipe(Effect.option));
      if (stat?.type !== "File") continue;
      files.set(attachment.id, {
        name: attachment.name,
        mimeType:
          attachment.type === "image" && "original" in attachment && attachment.original
            ? attachment.original.mimeType
            : attachment.mimeType,
        sizeBytes: Number(stat.size),
        path,
      });
    }

  for (const { label, path } of yield* HostFiles.read(threadIds)) {
    if (label === null) continue;
    const stat = Option.getOrUndefined(yield* fileSystem.stat(path).pipe(Effect.option));
    if (stat?.type !== "File") continue;
    const sizeBytes = Number(stat.size);
    // A clip the model heard is also an attachment, which is the copy to save.
    if ([...files.values()].some((file) => file.name === label && file.sizeBytes === sizeBytes))
      continue;
    files.set(path, {
      name: label,
      mimeType: Option.getOrElse(Mime.getType(path), () => "application/octet-stream"),
      sizeBytes,
      path,
    });
  }

  const agents = yield* sql<{
    readonly provider_instance_id: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
  }>`
    SELECT DISTINCT provider_instance_id, driver
    FROM orchestration_v2_projection_provider_threads
    WHERE thread_id IN ${sql.in(threadIds)} AND owner_node_id IS NULL
      AND provider_instance_id IS NOT NULL AND driver IS NOT NULL
      AND json_extract(payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
  `;
  const keeping = yield* Effect.filter(agents, (agent) =>
    registry.get(agent.provider_instance_id).pipe(
      Effect.map(
        (adapter) =>
          adapter.discardThread === undefined || adapter.discardMayBeUnsupported === true,
      ),
      // Without the Agent, Nodex cannot ask it to delete anything.
      Effect.orElseSucceed(() => true),
    ),
  );
  return {
    forks: [...forks.values()].map(({ threadId, title }) => ({ threadId, title })),
    files: [...files.values()],
    historyKeptBy: keeping.map((agent) => ({
      providerInstanceId: agent.provider_instance_id,
      driver: agent.driver,
    })),
  } satisfies Impact;
}, NodeSqliteClient.readOnly);
