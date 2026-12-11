import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  CHAT_IMAGE_MAX_BYTES,
  ChatAttachment,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  SnapShotAccessibility,
} from "./chatAttachment.ts";

const decodeAttachment = Schema.decodeUnknownEffect(ChatAttachment);
const decodeSnapShotAccessibility = Schema.decodeUnknownEffect(SnapShotAccessibility);

// Attachments ride on persisted events and thread streams with no client
// version negotiation. A type this build does not know must decode instead of
// failing the whole message.
it.effect("tolerates attachment types from newer builds", () =>
  Effect.gen(function* () {
    const attachment = yield* decodeAttachment({
      type: "somethingnew",
      id: "thread-1-00000000-0000-4000-8000-000000000003-glb",
      name: "scene.glb",
      mimeType: "model/gltf-binary",
      sizeBytes: 12,
    });
    assert.strictEqual(attachment.type, "somethingnew");
  }),
);

// The tolerant member must not catch malformed known attachments: a file over
// the size cap or an image with a bad mime has to fail its own schema, not
// slide through the open one with those constraints unchecked.
it.effect("rejects malformed known attachment types instead of tolerating them", () =>
  Effect.gen(function* () {
    const base = {
      id: "thread-1-00000000-0000-4000-8000-000000000003-pdf",
      name: "report.pdf",
      mimeType: "application/pdf",
    };
    const oversizedFile = yield* Effect.exit(
      decodeAttachment({ ...base, type: "file", sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1 }),
    );
    assert.strictEqual(Exit.isFailure(oversizedFile), true);
    const badMimeImage = yield* Effect.exit(
      decodeAttachment({ ...base, type: "image", mimeType: "application/pdf", sizeBytes: 12 }),
    );
    assert.strictEqual(Exit.isFailure(badMimeImage), true);
  }),
);

it.effect("decodes old images and both kinds of original within their separate caps", () =>
  Effect.gen(function* () {
    const legacy = {
      type: "image",
      id: "thread-1-00000000-0000-4000-8000-000000000003",
      name: "design.png",
      mimeType: "image/png",
      sizeBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
    } as const;
    assert.deepEqual(yield* decodeAttachment(legacy), legacy);
    const kept = { kind: "kept", mimeType: "image/png", sizeBytes: CHAT_IMAGE_MAX_BYTES } as const;
    const file = { ...kept, kind: "file", path: "/workspace/design.png" } as const;
    const stored = { ...legacy, mimeType: "image/jpeg", width: 2048, height: 1152 };
    for (const original of [kept, file, { ...file, path: "C:/Users/Test/design.png" }]) {
      const attachment = { ...stored, original };
      assert.deepEqual(yield* decodeAttachment(attachment), attachment);
    }
    for (const invalid of [
      { ...legacy, sizeBytes: legacy.sizeBytes + 1 },
      { ...stored, original: kept, sizeBytes: legacy.sizeBytes + 1 },
      { ...stored, original: { ...kept, sizeBytes: CHAT_IMAGE_MAX_BYTES + 1 } },
      { ...stored, original: { ...file, path: "C:design.png" } },
      { ...stored, original: { ...file, path: "relative/design.png" } },
      { ...stored, original: kept, width: 0 },
    ]) {
      assert.isTrue(Exit.isFailure(yield* Effect.exit(decodeAttachment(invalid))));
    }

    const withOriginal = { ...stored, original: kept };
    assert.isUndefined(getProviderAttachmentLimitError(Array.from({ length: 8 }, () => withOriginal)));
    assert.include(getProviderAttachmentLimitError(Array.from({ length: 9 }, () => withOriginal)) ?? "", "80 MiB");
  }),
);

it.effect("rejects accessibility trees above the serialized payload limit", () =>
  Effect.gen(function* () {
    const result = yield* Effect.exit(
      decodeSnapShotAccessibility({
        format: "element-tree",
        coordinateSpace: "captured-image",
        imageSize: { width: 800, height: 600 },
        truncated: false,
        root: {
          role: "window",
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          children: Array.from({ length: 10 }, () => ({
            role: "text",
            value: "x".repeat(8_000),
            bounds: null,
            children: [],
          })),
        },
      }),
    );

    assert.strictEqual(Exit.isFailure(result), true);
  }),
);

it("isProviderSendTurnSupportedImageMimeType accepts raster formats and rejects svg", () => {
  assert.strictEqual(isProviderSendTurnSupportedImageMimeType("image/png"), true);
  assert.strictEqual(isProviderSendTurnSupportedImageMimeType("IMAGE/JPEG"), true);
  assert.strictEqual(isProviderSendTurnSupportedImageMimeType("image/svg+xml"), false);
});
