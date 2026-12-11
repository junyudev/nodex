import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { OrchestrationV2TurnItemJson } from "@nodex/runtime-contracts";
import { claudeMcpToolCall } from "../orchestration-v2/Adapters/ClaudeMcpToolCall.ts";
import { stripUnservedToolOutputImageBytes } from "../orchestration-v2/toolOutputImageBytes.ts";
import {
  projectTurnItemForDetail,
  projectTurnItemForWire,
} from "../orchestration-v2/WireProjection.ts";
import { openRuntimeDatabase } from "../testUtils/runtimeDatabase.ts";
import type { PersistChatAttachmentsResult } from "@nodex/runtime-contracts";
import type { AgentWire } from "./Interface.ts";
import * as IdAllocator from "../../vendor/provider-core/src/server/IdAllocator.ts";
import { MessageId } from "@nodex/runtime-contracts";
import * as Application from "./Application.ts";
import { AgentRuntime } from "./Service.ts";

it.live("reads visible attachments by item and captured fork prefix across Projects", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-image-query-" });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const runtime = yield* AgentRuntime;
        for (const name of ["source", "fork", "foreign"]) {
          const workspaceRoot = path.join(home, name);
          yield* fs.makeDirectory(workspaceRoot);
          yield* runtime.handle({
            id: `project:${name}`,
            method: "project.upsert",
            input: { id: `project:${name}`, title: name, workspaceRoot },
          });
          yield* runtime.handle({
            id: `thread:${name}`,
            method: "command.dispatch",
            input: {
              command: {
                type: "thread.create",
                commandId: `create:${name}`,
                threadId: `thread:${name}`,
                projectId: `project:${name}`,
                title: name,
                modelSelection: { instanceId: "codex", model: "gpt-5.4" },
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                createdBy: "user",
                creationSource: "web",
              },
            },
          });
        }
        const source = path.join(home, "capture.png");
        const copySource = path.join(home, "copy.jpg");
        yield* fs.writeFile(source, Uint8Array.of(1, 2, 3));
        yield* fs.writeFile(copySource, Uint8Array.of(4, 5));
        const persisted = yield* runtime.handle({
          id: "image",
          method: "attachments.import",
          input: {
            threadId: "thread:source",
            messageId: "message:source",
            attachments: [
              {
                name: "capture.png",
                mimeType: "image/jpeg",
                sizeBytes: 2,
                source: copySource,
                width: 20,
                height: 10,
                original: { kind: "file", path: source, mimeType: "image/png", sizeBytes: 3 },
              },
            ],
          },
        });
        const image = (persisted as AgentWire<PersistChatAttachmentsResult>).attachments[0]!;
        const audio = "AAAB".repeat(100_000);
        // Storage boundary: controlled fork-cutoff and post-fork records exercise the real indexed read.
        yield* Effect.sync(() => {
          const db = openRuntimeDatabase(runtime.identity.databasePath);
          try {
            const now = "2026-10-14T00:00:00.000Z";
            for (const ordinal of [1, 2])
              db.prepare(
                `INSERT INTO orchestration_v2_projection_runs (run_id,thread_id,ordinal,provider,status,requested_at,payload_json) VALUES (?, 'thread:source', ?, 'codex', 'completed', ?, '{}')`,
              ).run(`run:${ordinal}`, ordinal, now);
            db.prepare(
              `UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.forkedFrom', json(?)) WHERE thread_id = 'thread:fork'`,
            ).run(JSON.stringify({ type: "run", threadId: "thread:source", runId: "run:1" }));
            for (const [id, runId, type] of [
              [
                IdAllocator.derive.userTurnItem({ messageId: MessageId.make("message:source") }),
                "run:1",
                "user_message",
              ],
              ["item:late", "run:2", "assistant_message"],
              ["item:text", "run:1", "assistant_message"],
              ["item:tool", "run:1", "dynamic_tool"],
              ["item:tool-late", "run:2", "dynamic_tool"],
              ["item:dynamic-audio", "run:1", "dynamic_tool"],
              ["item:claude", "run:1", "dynamic_tool"],
            ] as const) {
              const payload = {
                id,
                threadId: "thread:source",
                runId,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                nativeExecutionToken: null,
                parentItemId: null,
                ordinal: 1,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type,
                messageId: id,
                text: "Message",
                ...(type === "user_message"
                  ? { inputIntent: "turn_start", createdBy: "user", creationSource: "web" }
                  : { streaming: false }),
                attachments: id === "item:text" ? [] : [image],
                ...(type === "dynamic_tool"
                  ? {
                      toolName: "node_repl.js",
                      input: {},
                      mcpToolCall: {
                        type: "mcpToolCall",
                        id: `native:${id}`,
                        server: "node_repl",
                        tool: "js",
                        status: "completed",
                        arguments: {},
                        result: {
                          content: [
                            { type: "text", text: "Screenshot and narration" },
                            { type: "image", mimeType: "image/png", data: "AQID" },
                            { type: "audio", mimeType: "audio/wav", data: audio },
                            { type: "audio", mimeType: "audio/wav", data: "AA=B" },
                          ],
                        },
                      },
                    }
                  : {}),
              };
              let storedPayload: unknown =
                id === "item:dynamic-audio"
                  ? {
                      ...payload,
                      mcpToolCall: undefined,
                      output: [
                        { type: "inputText", text: "Narration" },
                        { type: "inputAudio", audioUrl: `data:audio/mp4;base64,${audio}` },
                      ],
                    }
                  : payload;
              if (id === "item:claude" && type === "dynamic_tool") {
                const png = Buffer.alloc(128, 7).toString("base64");
                const output = {
                  content: [
                    { type: "text", text: "Screenshots" },
                    {
                      type: "image",
                      source: { type: "base64", media_type: "image/png", data: png },
                    },
                    {
                      type: "text",
                      text: "[Image: source: /tmp/session/tool-results/first.png]",
                    },
                    {
                      type: "image",
                      source: { type: "base64", media_type: "image/jpeg", data: "BAUG" },
                    },
                    {
                      type: "text",
                      text: "[Image: source: /tmp/session/tool-results/second.jpg]",
                    },
                    {
                      type: "image",
                      source: { type: "base64", media_type: "image/svg+xml", data: png },
                    },
                  ],
                  _meta: { "codex/toolSurface": { kind: "browserUse", backend: "iab" } },
                  structuredContent: { captured: 2 },
                };
                const toolName = "mcp__node_repl__js";
                const call = claudeMcpToolCall({
                  toolName,
                  nativeItemId: "claude-use",
                  arguments: { code: "capture()" },
                  output,
                  status: "completed",
                  startedAtMs: 0,
                  updatedAtMs: 250,
                });
                const decoded = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson)({
                  ...payload,
                  toolName,
                  output,
                  mcpToolCall: call,
                  nativeItemRef: {
                    driver: "claudeAgent",
                    nativeId: "claude-use",
                    strength: "strong",
                  },
                });
                const stored = stripUnservedToolOutputImageBytes(decoded);
                // A reload and on-demand detail read must preserve normalized content positions.
                const restored = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson)(
                  Schema.encodeSync(OrchestrationV2TurnItemJson)(stored),
                );
                const detail = projectTurnItemForDetail(restored);
                expect(detail).toMatchObject({
                  mcpToolCall: {
                    result: {
                      content: [
                        { type: "text", text: "Screenshots" },
                        { type: "image", mimeType: "image/png" },
                        { type: "image", mimeType: "image/jpeg" },
                        { type: "image", mimeType: "image/svg+xml" },
                      ],
                      _meta: output._meta,
                      structuredContent: output.structuredContent,
                    },
                  },
                });
                expect(JSON.stringify(detail)).not.toContain(png);
                expect(projectTurnItemForWire(restored)).toMatchObject({
                  outputOmitted: true,
                  mcpToolCall: { result: { content: [], _meta: output._meta } },
                });
                storedPayload = Schema.encodeSync(OrchestrationV2TurnItemJson)(stored);
              }
              db.prepare(
                `INSERT INTO orchestration_v2_projection_turn_items (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json) VALUES (?, 'thread:source', ?, 1, ?, 'completed', ?, ?)`,
              ).run(id, runId, type, now, JSON.stringify(storedPayload));
            }
          } finally {
            db.close();
          }
        });
        const query = (
          threadId: string,
          itemId: string,
          attachmentId = image.id,
          sourceThreadId = "thread:source",
        ) =>
          runtime.handle({
            id: `image:${threadId}:${itemId}`,
            method: "thread.attachment",
            input: { threadId, sourceThreadId, itemId, attachmentId },
          });
        const expected = {
          path: path.join(home, "userdata", "attachments", `${image.id}.jpg`),
          originalPath: source,
          attachment: image,
        };
        expect(
          yield* query(
            "thread:source",
            IdAllocator.derive.userTurnItem({ messageId: MessageId.make("message:source") }),
          ),
        ).toEqual(expected);
        expect(yield* query("thread:source", "item:late")).toEqual(expected);
        expect(
          yield* runtime.handle({
            id: "inbound-image",
            method: "thread.message-attachment",
            input: {
              threadId: "thread:source",
              messageId: "message:source",
              attachmentId: image.id,
            },
          }),
        ).toEqual(expected);
        expect(
          yield* runtime.handle({
            id: "foreign-inbound-image",
            method: "thread.message-attachment",
            input: {
              threadId: "thread:foreign",
              messageId: "message:source",
              attachmentId: image.id,
            },
          }),
        ).toBeNull();

        expect(
          yield* query(
            "thread:fork",
            IdAllocator.derive.userTurnItem({ messageId: MessageId.make("message:source") }),
          ),
        ).toEqual(expected);
        expect(yield* query("thread:fork", "item:late")).toBeNull();
        yield* fs.writeFileString(source, "new size");
        expect(yield* query("thread:source", "item:late")).toEqual({
          path: expected.path,
          attachment: image,
        });
        yield* fs.remove(source);
        expect(yield* query("thread:source", "item:late")).toEqual({
          path: expected.path,
          attachment: image,
        });
        expect(
          yield* query(
            "thread:foreign",
            IdAllocator.derive.userTurnItem({ messageId: MessageId.make("message:source") }),
          ),
        ).toBeNull();
        expect(yield* query("thread:source", "item:text")).toBeNull();
        expect(
          yield* query(
            "thread:fork",
            IdAllocator.derive.userTurnItem({ messageId: MessageId.make("message:source") }),
            "other-image",
          ),
        ).toBeNull();
        expect(
          (yield* query(
            "thread:fork",
            IdAllocator.derive.userTurnItem({ messageId: MessageId.make("message:source") }),
            "../../private",
          ).pipe(Effect.result))._tag,
        ).toBe("Failure");
        const mcpAudio = { dataUrl: `data:audio/wav;base64,${audio}` };
        expect(yield* query("thread:source", "item:tool", "tool-result:2")).toEqual(mcpAudio);
        expect(yield* query("thread:fork", "item:tool", "tool-result:2")).toEqual(mcpAudio);
        expect(yield* query("thread:foreign", "item:tool", "tool-result:2")).toBeNull();
        expect(yield* query("thread:source", "item:tool", "tool-result:3")).toBeNull();
        expect(yield* query("thread:source", "item:dynamic-audio", "tool-result:1")).toEqual({
          dataUrl: `data:audio/mp4;base64,${audio}`,
        });
        const toolImage = { dataUrl: "data:image/png;base64,AQID" };
        expect(yield* query("thread:source", "item:tool", "tool-result:1")).toEqual(toolImage);
        expect(yield* query("thread:fork", "item:tool", "tool-result:1")).toEqual(toolImage);
        expect(yield* query("thread:fork", "item:tool-late", "tool-result:1")).toBeNull();
        expect(yield* query("thread:foreign", "item:tool", "tool-result:1")).toBeNull();
        expect(yield* query("thread:source", "item:tool", "tool-result:0")).toBeNull();
        expect(yield* query("thread:source", "item:tool", "tool-result:4")).toBeNull();
        expect(
          yield* query("thread:fork", "item:tool", "tool-result:1", "thread:foreign"),
        ).toBeNull();
        expect(yield* query("thread:source", "item:claude", "tool-result:1")).toEqual({
          dataUrl: `data:image/png;base64,${Buffer.alloc(128, 7).toString("base64")}`,
        });
        expect(yield* query("thread:fork", "item:claude", "tool-result:2")).toEqual({
          dataUrl: "data:image/jpeg;base64,BAUG",
        });
        expect(yield* query("thread:source", "item:claude", "tool-result:3")).toBeNull();
        expect(yield* query("thread:source", "item:claude", "tool-result:4")).toBeNull();
        expect(yield* query("thread:foreign", "item:claude", "tool-result:1")).toBeNull();
        yield* fs.remove(expected.path);
        expect(
          yield* query(
            "thread:source",
            IdAllocator.derive.userTurnItem({ messageId: MessageId.make("message:source") }),
          ),
        ).toBeNull();
      }).pipe(
        Effect.provide(Application.layer({ home, cwd: home, providers: {} }, () => Effect.void)),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
