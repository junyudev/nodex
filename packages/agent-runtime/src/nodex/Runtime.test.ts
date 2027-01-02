import { ASYNC_WAIT_TIMEOUT_MS } from "../testUtils/testTimeouts.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { DatabaseSync } from "node:sqlite";
import * as Application from "./Application.ts";
import { AgentRuntime } from "./Service.ts";

const day = 24 * 60 * 60 * 1000;
const effectRow = (input: {
  readonly id: string;
  readonly status: "succeeded" | "cancelled" | "failed";
  readonly completedAt: string;
}) => [
  input.id,
  `command:${input.id}`,
  "thread:retained",
  "terminal.cleanup",
  JSON.stringify({ type: "terminal.cleanup" }),
  input.status,
  input.completedAt,
  input.completedAt,
  input.completedAt,
  input.completedAt,
];

it.live("prunes settled outbox receipts after recovery in the production composition", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-runtime-prune-" });
    const cwd = path.join(home, "workspace");
    yield* fs.makeDirectory(cwd);
    const configuration = { home, cwd, providers: {} };
    const databasePath = yield* Effect.scoped(
      AgentRuntime.useSync((runtime) => runtime.identity.databasePath).pipe(
        Effect.provide(Application.layer(configuration, () => Effect.void)),
      ),
    );

    const now = Date.now();
    const database = new DatabaseSync(databasePath);
    try {
      const insert = database.prepare(`INSERT INTO orchestration_v2_effect_outbox(
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        available_at, created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const old = new Date(now - 8 * day).toISOString();
      insert.run(...effectRow({ id: "old-succeeded", status: "succeeded", completedAt: old }));
      insert.run(...effectRow({ id: "old-cancelled", status: "cancelled", completedAt: old }));
      insert.run(...effectRow({ id: "old-failed", status: "failed", completedAt: old }));
      insert.run(
        ...effectRow({
          id: "recent-succeeded",
          status: "succeeded",
          completedAt: new Date(now - day).toISOString(),
        }),
      );
    } finally {
      database.close();
    }

    const remaining = yield* Effect.scoped(
      Effect.gen(function* () {
        yield* AgentRuntime;
        return yield* Effect.sync(() => {
          const reader = new DatabaseSync(databasePath, { readOnly: true });
          try {
            return reader
              .prepare("SELECT effect_id FROM orchestration_v2_effect_outbox ORDER BY effect_id")
              .all()
              .map((row) => row.effect_id);
          } finally {
            reader.close();
          }
        }).pipe(
          Effect.repeat({
            until: (ids) => !ids.includes("old-succeeded"),
            schedule: Schedule.spaced("20 millis"),
          }),
          Effect.timeout(ASYNC_WAIT_TIMEOUT_MS),
        );
      }).pipe(Effect.provide(Application.layer(configuration, () => Effect.void))),
    );

    // Failed receipts protect retry decisions; recent receipts still deduplicate replays.
    expect(remaining).toEqual(["old-failed", "recent-succeeded"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("deletes a shared attachment only after its last live Session is deleted", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-runtime-cleanup-" });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const runtime = yield* AgentRuntime;
        const request = (method: string, input: unknown) =>
          runtime.handle({
            id: `${method}:${JSON.stringify(input).length}:${Math.random()}`,
            method,
            input,
          });
        yield* request("project.upsert", {
          id: "project:cleanup",
          title: "Cleanup",
          workspaceRoot: home,
        });
        const create = (name: string) => ({
          type: "thread.create",
          commandId: `create:${name}`,
          threadId: `thread:${name}`,
          projectId: "project:cleanup",
          title: name,
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* request("command.dispatch", { command: create("source") });
        const source = path.join(home, "capture.png");
        const copySource = path.join(home, "copy.jpg");
        yield* fs.writeFile(source, Uint8Array.of(1, 2, 3));
        yield* fs.writeFile(copySource, Uint8Array.of(4, 5));
        const notes = path.join(home, "notes.txt");
        yield* fs.writeFileString(notes, "notes");
        const persisted = (yield* request("attachments.import", {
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
              original: { kind: "kept", source, mimeType: "image/png", sizeBytes: 3 },
            },
            {
              name: "capture.png",
              mimeType: "image/jpeg",
              sizeBytes: 2,
              source: copySource,
              original: { kind: "file", path: source, mimeType: "image/png", sizeBytes: 3 },
            },
            { name: "notes.txt", mimeType: "text/plain", sizeBytes: 5, source: notes },
          ],
        })) as { readonly attachments: ReadonlyArray<{ readonly id: string }> };
        expect(yield* request("thread.fork-source", { threadId: "thread:source" })).toBeNull();
        const image = persisted.attachments[0]!;
        const attachmentDir = path.join(home, "userdata", "attachments");
        const ownedPaths = [
          path.join(attachmentDir, `${image.id}.jpg`),
          path.join(attachmentDir, "originals", `${image.id}.png`),
          path.join(attachmentDir, `${persisted.attachments[1]!.id}.jpg`),
          path.join(attachmentDir, `${persisted.attachments[2]!.id}.txt`),
        ];
        yield* request("command.dispatch", {
          command: {
            type: "message.dispatch",
            commandId: "send:source",
            threadId: "thread:source",
            messageId: "message:source",
            text: "Look at this",
            attachments: persisted.attachments,
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          },
        });
        const outcome = (yield* request("run.outcome", {
          threadId: "thread:source",
          messageId: "message:source",
        }).pipe(
          Effect.repeat({
            until: (value) =>
              value !== null &&
              !["preparing", "queued", "starting", "running"].includes(
                (value as { readonly status: string }).status,
              ),
            schedule: Schedule.spaced("20 millis"),
          }),
          Effect.timeout(ASYNC_WAIT_TIMEOUT_MS),
        )) as { readonly runId: string };
        expect(outcome).toMatchObject({ userMessageId: "message:source" });
        expect(
          yield* request("run.outcome", { threadId: "thread:source", runId: outcome.runId }),
        ).toEqual(outcome);
        expect(
          yield* request("thread.authority", { threadId: "thread:source", runId: outcome.runId }),
        ).toBeNull();
        for (const invalid of [
          { threadId: "thread:source" },
          { threadId: "thread:source", runId: outcome.runId, messageId: "message:source" },
        ])
          expect(yield* request("run.outcome", invalid).pipe(Effect.isFailure)).toBe(true);
        expect(yield* request("thread.fork-source", { threadId: "thread:source" })).toBe(
          outcome.runId,
        );
        yield* request("command.dispatch", {
          command: {
            type: "thread.fork",
            commandId: "fork:source",
            sourceThreadId: "thread:source",
            targetThreadId: "thread:fork",
            sourcePoint: { type: "run", runId: outcome.runId },
            rootPolicy: "independent_root",
            createdBy: "user",
            creationSource: "web",
          },
        });
        expect(
          yield* request("thread.fork-source", {
            threadId: "thread:fork",
            runId: outcome.runId,
          }),
        ).toBeNull();
        const erased = (threadId: string) =>
          Effect.sync(() => {
            const reader = new DatabaseSync(runtime.identity.databasePath, { readOnly: true });
            try {
              return reader
                .prepare(
                  `SELECT json_extract(payload_json, '$.erasedAt') AS at
                   FROM orchestration_v2_projection_threads WHERE thread_id = ?`,
                )
                .get(threadId)?.at;
            } finally {
              reader.close();
            }
          });
        const impact = (threadId: string) => request("thread.deletion-impact", { threadId });
        const allPresent = Effect.forEach(ownedPaths, (owned) => fs.exists(owned)).pipe(
          Effect.map((present) => present.every(Boolean)),
        );

        expect(yield* allPresent).toBe(true);
        // A kept original is what the person sent, so that is the copy worth saving.
        expect(yield* impact("thread:source")).toMatchObject({
          forks: [{ threadId: "thread:fork" }],
          files: [
            { name: "capture.png", mimeType: "image/png", sizeBytes: 3 },
            { name: "capture.png" },
            { name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 },
          ],
          historyKeptBy: [],
        });
        expect(yield* impact("thread:fork")).toMatchObject({ forks: [] });
        yield* request("command.dispatch", {
          command: { type: "thread.delete", commandId: "delete:source", threadId: "thread:source" },
        });
        yield* request("command.dispatch", { command: create("unrelated") });
        yield* request("command.dispatch", {
          command: {
            type: "thread.delete",
            commandId: "delete:unrelated",
            threadId: "thread:unrelated",
          },
        });
        const awaitErased = (threadId: string) =>
          erased(threadId).pipe(
            Effect.repeat({
              until: (at) => at !== null && at !== undefined,
              schedule: Schedule.spaced("20 millis"),
            }),
            Effect.timeout(ASYNC_WAIT_TIMEOUT_MS),
          );
        // Erasing got past the source: the fork still shows its history and its files.
        yield* awaitErased("thread:unrelated");
        expect(yield* erased("thread:source")).toBeNull();
        expect(yield* allPresent).toBe(true);

        yield* request("command.dispatch", {
          command: { type: "thread.delete", commandId: "delete:fork", threadId: "thread:fork" },
        });
        yield* awaitErased("thread:fork");
        yield* awaitErased("thread:source");
        for (const ownedPath of ownedPaths) expect(yield* fs.exists(ownedPath)).toBe(false);
        expect(yield* fs.readFile(source)).toEqual(Buffer.from([1, 2, 3]));
      }).pipe(
        Effect.provide(
          Application.layer(
            {
              home,
              cwd: home,
              // An unavailable native binary fails the Run after its user message is recorded.
              providers: {
                codex: {
                  driver: "codex",
                  config: {
                    binaryPath: path.join(home, "missing-codex"),
                    homePath: path.join(home, "codex"),
                  },
                },
              },
            },
            () => Effect.void,
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("reads durable accepted and rejected command receipts after runtime restart", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-runtime-admission-" });
    const configuration = { home, cwd: home, providers: {} };
    const use = (verify: boolean) =>
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* AgentRuntime;
          const request = (method: string, input: unknown) =>
            runtime.handle({ id: `${method}:${JSON.stringify(input)}`, method, input });
          if (!verify) {
            yield* request("project.upsert", {
              id: "project:one",
              title: "Test",
              workspaceRoot: home,
            });
            yield* request("command.dispatch", {
              command: {
                type: "thread.create",
                commandId: "create:one",
                threadId: "thread:one",
                projectId: "project:one",
                title: "Test",
                modelSelection: { instanceId: "codex", model: "test" },
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                createdBy: "user",
                creationSource: "web",
              },
            });
            const rejected = yield* request("command.dispatch", {
              command: {
                type: "thread.archive",
                commandId: "reject:one",
                threadId: "thread:missing",
              },
            }).pipe(Effect.result);
            expect(rejected._tag).toBe("Failure");
            return;
          }
          const accepted = yield* request("command.receipt", {
            commandId: "create:one",
            threadId: "thread:one",
          });
          expect(accepted).toMatchObject({ status: "accepted", error: null });
          const rejected = yield* request("command.receipt", {
            commandId: "reject:one",
            threadId: "thread:missing",
          });
          expect(rejected).toMatchObject({ status: "rejected" });
          expect(
            yield* request("command.receipt", { commandId: "never-sent", threadId: "thread:one" }),
          ).toBeNull();
          const mismatch = yield* request("command.receipt", {
            commandId: "create:one",
            threadId: "thread:other",
          }).pipe(Effect.result);
          expect(mismatch._tag).toBe("Failure");
        }).pipe(Effect.provide(Application.layer(configuration, () => Effect.void))),
      );
    yield* use(false);
    yield* use(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live.each(["attached", "promoted"] as const)(
  "resumes the %s side chat after Runtime restart",
  (state) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-persistent-side-" });
      const path = yield* Path.Path;
      const configuration = {
        home,
        cwd: home,
        providers: {
          codex: {
            driver: "codex" as const,
            config: {
              binaryPath: path.join(home, "missing-codex"),
              homePath: path.join(home, "codex"),
            },
          },
        },
      };
      const use = (create: boolean) =>
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* AgentRuntime;
            const request = (method: string, input: unknown) =>
              runtime.handle({ id: `${method}:${JSON.stringify(input)}`, method, input });
            if (create) {
              yield* request("project.upsert", {
                id: "project:side",
                title: "Side chats",
                workspaceRoot: home,
              });
              yield* request("command.dispatch", {
                command: {
                  type: "thread.create",
                  commandId: "persistent:create",
                  threadId: "thread:source",
                  projectId: "project:side",
                  title: "Source",
                  modelSelection: { instanceId: "codex", model: "test" },
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  createdBy: "user",
                  creationSource: "web",
                },
              });
              yield* request("command.dispatch", {
                command: {
                  type: "thread.fork",
                  commandId: "persistent:side",
                  sourceThreadId: "thread:source",
                  targetThreadId: "thread:side",
                  sourcePoint: { type: "latest_stable" },
                  sideChat: true,
                  rootPolicy: "independent_root",
                  createdBy: "user",
                  creationSource: "web",
                },
              });
              if (state === "promoted") {
                yield* request("command.dispatch", {
                  command: {
                    type: "thread.promote_side_chat",
                    commandId: "persistent:promote",
                    threadId: "thread:side",
                  },
                });
              }
              return runtime.identity.databasePath;
            }
            expect(yield* request("thread.read", { threadId: "thread:side" })).toMatchObject({
              id: "thread:side",
              deletedAt: null,
            });
            const control = yield* request("thread.control", { threadId: "thread:side" });
            if (state === "promoted") {
              expect(control).toMatchObject({
                projection: {
                  thread: { capturedContext: true, promotedSideChatContext: "retained" },
                },
              });
              expect(control).not.toHaveProperty("projection.thread.sideChat");
            } else {
              expect(control).toMatchObject({
                projection: { thread: { sideChat: { sourceThreadId: "thread:source" } } },
              });
            }
            expect(yield* request("execution.roots", {})).toMatchObject({
              items:
                state === "promoted"
                  ? [{ rootThreadId: "thread:side" }, { rootThreadId: "thread:source" }]
                  : [{ rootThreadId: "thread:source" }],
            });
            yield* request("command.dispatch", {
              command: {
                type: "message.dispatch",
                commandId: "persistent:continue",
                threadId: "thread:side",
                messageId: "message:continue",
                text: "Continue this side question",
                attachments: [],
                dispatchMode: { type: "start_immediately" },
                createdBy: "user",
                creationSource: "web",
              },
            });
            expect(
              yield* request("command.receipt", {
                commandId: "persistent:continue",
                threadId: "thread:side",
              }),
            ).toMatchObject({ status: "accepted" });
            return runtime.identity.databasePath;
          }).pipe(Effect.provide(Application.layer(configuration, () => Effect.void))),
        );
      const databasePath = yield* use(true);
      // Inspect between scopes so shutdown deletion cannot be hidden by startup recovery.
      yield* Effect.sync(() => {
        const database = new DatabaseSync(databasePath, { readOnly: true });
        try {
          expect(
            database
              .prepare(
                "SELECT deleted_at FROM orchestration_v2_projection_threads WHERE thread_id = ?",
              )
              .get("thread:side")?.deleted_at,
          ).toBeNull();
        } finally {
          database.close();
        }
      });
      yield* use(false);
    }).pipe(Effect.provide(NodeServices.layer)),
);
