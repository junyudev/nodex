// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { createHash } from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ThreadId,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../config.ts";
import {
  attachmentRelativePath,
  resolveAttachmentPath,
  resolveKeptOriginalPath,
} from "../attachmentStore.ts";
import { importChatAttachments } from "./ImportChatAttachments.ts";
const layer = ServerConfig.layerTest(process.cwd(), { prefix: "nodex-import-attachments-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.effect(
  "owns all bytes of a legal multi-image path import above the transport frame budget",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const sourceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-large-import-test-" });
      const digests: string[] = [];
      const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
      const attachments = [];
      for (const [index, value] of [0x51, 0xb4].entries()) {
        const bytes = new Uint8Array(9 * 1024 * 1024).fill(value);
        const source = NodePath.join(sourceRoot, String(index));
        yield* fs.writeFile(source, bytes, { mode: 0o400 });
        digests.push(digest(bytes));
        attachments.push({
          name: `Image ${index + 1}.png`,
          mimeType: "image/png",
          sizeBytes: bytes.byteLength,
          source,
        });
      }
      const input = {
        threadId: ThreadId.make("thread:large-images"),
        messageId: MessageId.make("message:large-images"),
        attachments,
      };
      assert.isAbove(
        attachments.reduce((total, item) => total + item.sizeBytes, 0),
        16 * 1024 * 1024,
      );
      assert.isBelow(Buffer.byteLength(JSON.stringify(input)), 16 * 1024 * 1024);
      const imported = yield* importChatAttachments(input);
      for (const attachment of attachments) yield* fs.remove(attachment.source);
      assert.lengthOf(imported, 2);
      for (const [index, attachment] of imported.entries()) {
        const copy = NodePath.join(config.attachmentsDir, attachmentRelativePath(attachment)!);
        assert.equal(attachment.type, "image");
        assert.equal(digest(yield* fs.readFile(copy)), digests[index]);
      }
    }).pipe(Effect.provide(layer)),
);
it.effect(
  "imports authorized files and images durably, dedupes retries and refuses changed resources",
  () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const source = NodePath.join(config.attachmentsDir, "source.txt");
      NodeFS.writeFileSync(source, "resource");
      const imageSource = NodePath.join(config.attachmentsDir, "source.png");
      NodeFS.writeFileSync(imageSource, Uint8Array.of(1, 2, 3));
      const request = {
        threadId: ThreadId.make("thread:resources"),
        messageId: MessageId.make("message:resources"),
        attachments: [
          {
            name: "notes.wav",
            mimeType: "audio/wav",
            sizeBytes: 8,
            source,
            audioInput: { dictation: { durationMs: 1_200 } },
          },
          {
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 3,
            source: imageSource,
          },
          {
            name: "Pasted text.txt",
            mimeType: "text/plain",
            sizeBytes: 8,
            source,
            pastedText: { preview: "resource", characterCount: 8 },
          },
        ],
      };
      const first = yield* importChatAttachments(request);
      const retry = yield* importChatAttachments(request);
      assert.deepEqual(first, retry);
      assert.deepEqual(
        first.map((item) => item.type),
        ["file", "image", "file"],
      );
      assert.deepEqual("source" in first[0]! ? first[0].source : undefined, {
        _tag: "audio-input",
        dictation: { durationMs: 1_200 },
      });
      assert.deepEqual("source" in first[2]! ? first[2].source : undefined, {
        _tag: "pasted-text",
        preview: "resource",
        characterCount: 8,
      });
      assert.equal(
        NodeFS.readFileSync(
          NodePath.join(config.attachmentsDir, attachmentRelativePath(first[0]!)!),
          "utf8",
        ),
        "resource",
      );
      NodeFS.writeFileSync(source, "changed-size");
      assert.equal((yield* importChatAttachments(request).pipe(Effect.result))._tag, "Failure");
      assert.equal(
        (yield* importChatAttachments({
          ...request,
          attachments: [
            {
              ...request.attachments[0]!,
              source: "/missing",
              sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1,
            },
          ],
        }).pipe(Effect.result))._tag,
        "Failure",
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("copies a kept original and keys its identity on both files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-image-source-" });
    const source = NodePath.join(sourceDir, "design.png");
    const copySource = NodePath.join(sourceDir, "copy.jpg");
    const original = new Uint8Array(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1).fill(0x8a);
    const copy = Uint8Array.of(1, 2, 3);
    yield* fs.writeFile(source, original);
    yield* fs.writeFile(copySource, copy);

    const request = {
      threadId: ThreadId.make("thread:image"),
      messageId: MessageId.make("message:image"),
      attachments: [
        {
          name: "design.png",
          mimeType: "image/jpeg",
          sizeBytes: copy.byteLength,
          source: copySource,
          width: 2048,
          height: 1152,
          original: {
            kind: "kept" as const,
            source,
            mimeType: "image/png",
            sizeBytes: original.byteLength,
          },
        },
      ],
    };
    const [first, retry] = yield* Effect.all(
      [importChatAttachments(request), importChatAttachments(request)],
      { concurrency: 2 },
    );
    assert.deepEqual(retry, first);
    const attachment = first[0]!;
    if (attachment.type !== "image" || !("original" in attachment))
      throw new Error("Expected image");
    assert.equal(attachment.sizeBytes, 3);
    assert.deepEqual(attachment.original, {
      kind: "kept",
      mimeType: "image/png",
      sizeBytes: original.byteLength,
    });

    yield* fs.writeFile(copySource, Uint8Array.of(4, 5, 6));
    const changedCopy = yield* importChatAttachments(request);
    assert.notEqual(changedCopy[0]!.id, attachment.id);
    original[0] = 0xff;
    yield* fs.writeFile(source, original);
    const changedOriginal = yield* importChatAttachments(request);
    assert.notEqual(changedOriginal[0]!.id, changedCopy[0]!.id);

    yield* fs.remove(source);
    yield* fs.remove(copySource);
    original[0] = 0x8a;
    const path = resolveAttachmentPath({ attachmentsDir, attachment });
    const keptPath = resolveKeptOriginalPath({ attachmentsDir, attachment });
    assert.equal(path, NodePath.join(attachmentsDir, `${attachment.id}.jpg`));
    assert.equal(keptPath, NodePath.join(attachmentsDir, "originals", `${attachment.id}.png`));
    assert.equal(Buffer.compare(yield* fs.readFile(path!), copy), 0);
    assert.equal(Buffer.compare(yield* fs.readFile(keptPath!), original), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("verifies a file original in place and keys its identity on path and contents", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-file-original-" });
    const path = NodePath.join(sourceDir, "original.png");
    const otherPath = NodePath.join(sourceDir, "same-bytes.png");
    const source = NodePath.join(sourceDir, "copy.jpg");
    yield* fs.writeFileString(path, "raw");
    yield* fs.writeFileString(otherPath, "raw");
    yield* fs.writeFileString(source, "cp");

    const original = { kind: "file", path, mimeType: "image/png", sizeBytes: 3 } as const;
    const resource = {
      name: "original.png",
      mimeType: "image/jpeg",
      sizeBytes: 2,
      source,
      original,
    };
    const request = {
      threadId: ThreadId.make("thread:file"),
      messageId: MessageId.make("message:file"),
      attachments: [resource],
    };
    const [attachment] = yield* importChatAttachments(request);
    assert.deepPropertyVal(attachment, "original", original);
    assert.equal(yield* fs.readFileString(path), "raw");
    assert.equal(
      yield* fs.readFileString(resolveAttachmentPath({ attachmentsDir, attachment: attachment! })!),
      "cp",
    );
    assert.isFalse(yield* fs.exists(NodePath.join(attachmentsDir, "originals")));

    const retryWithOriginal = (other: typeof original) =>
      importChatAttachments({ ...request, attachments: [{ ...resource, original: other }] });
    const [other] = yield* retryWithOriginal({ ...original, path: otherPath });
    assert.notEqual(other!.id, attachment!.id);
    yield* fs.writeFileString(path, "new");
    const [replaced] = yield* importChatAttachments(request);
    assert.notEqual(replaced!.id, attachment!.id);
    yield* fs.writeFileString(path, "different size");
    assert.isTrue(yield* Effect.isFailure(importChatAttachments(request)));
    assert.isTrue(yield* Effect.isFailure(retryWithOriginal({ ...original, path: sourceDir })));
    yield* fs.remove(path);
    assert.isTrue(yield* Effect.isFailure(importChatAttachments(request)));
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses oversized stored copies, image originals on files, and data URL sources", () =>
  Effect.gen(function* () {
    const resource = {
      name: "design.png",
      mimeType: "image/png",
      sizeBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1,
      source: "/missing.png",
    };
    const fail = (resource: Parameters<typeof importChatAttachments>[0]["attachments"][number]) =>
      importChatAttachments({
        threadId: ThreadId.make("thread:invalid"),
        messageId: MessageId.make("message:invalid"),
        attachments: [resource],
      }).pipe(Effect.flip);
    assert.include((yield* fail(resource)).message, "10 MiB");
    assert.include(
      (yield* fail({
        ...resource,
        mimeType: "text/plain",
        original: { kind: "kept", mimeType: "image/png", sizeBytes: 1, source: "/missing" },
      })).message,
      "Only images can have an original",
    );
    assert.include(
      (yield* fail({ ...resource, sizeBytes: 3, source: "data:image/png;base64,AQID" })).message,
      "absolute local file path",
    );
  }).pipe(Effect.provide(layer)),
);
