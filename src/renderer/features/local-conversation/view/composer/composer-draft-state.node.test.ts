import { afterEach, expect, test } from "vite-plus/test";
import {
  createMaitaiStore,
  disposeMaitaiStore,
  getConcretePersistedAtom,
  preloadPersistedAtom,
  setMaitaiPersistenceTransport,
  type MaitaiStore,
} from "@/lib/maitai";
import type { PersistedAtomTransport } from "@/lib/persisted-atom-store";
import type {
  PersistedAtomEvent,
  PersistedAtomMutation,
  PersistedAtomSnapshot,
} from "../../../../../shared/ipc-api";
import {
  COMPOSER_DRAFTS_STORAGE_KEY,
  EMPTY_COMPOSER_DRAFT,
  decodeComposerDraftMap,
  type SavedComposerDraft,
} from "../../../../../shared/saved-composer-draft";
import type { ResponseTextAnnotation } from "../../../../../shared/thread-text-selection";
import type { CodexReviewDiffCommentAttachment } from "../../../../../shared/types";
import {
  backfillComposerDraftAliases,
  buildComposerDraftAliases,
  changedComposerDraftParts,
  composerDraftsAtom,
  projectComposerDraftParts,
  readComposerDraft,
  readSessionComposerDraftExcerpt,
  readyComposerPastedText,
  restoreComposerImages,
  writeComposerDraft,
  type ComposerImageAttachment,
} from "./composer-draft-state";
import { buildComposerImagePromptInputs } from "./image-attachments/composer-image-attachment-model";

const annotation: ResponseTextAnnotation = {
  id: "annotation",
  text: "selected\nreply",
  annotation: "My question",
  source: {
    kind: "response",
    threadId: "thread_1",
    messageId: "assistant_1",
    startOffset: 0,
    endOffset: 14,
    rangeText: "selected\nreply",
  },
};
const review: CodexReviewDiffCommentAttachment = {
  id: "review",
  type: "comment",
  content: [{ content_type: "text", text: "Add a test here" }],
  position: { side: "right", path: "progress.ts", line: 6, start_line: 3 },
  localDiffHunk: "+const pending = false;",
  source: { kind: "review-diff", label: "Uncommitted" },
  createdAt: 123,
};
const managedSource = "nodex://assets/toolbar.png";
const persistedImage = {
  id: "image",
  filename: "toolbar.png",
  mimeType: "image/png",
  hostId: "remote",
  managedSource,
  localPath: "/tmp/toolbar.png",
};
const image: ComposerImageAttachment = {
  ...persistedImage,
  src: "data:image/png;base64,iVBORw0KGgo=",
  origin: "paste",
  generation: 1,
  materialization: { hostId: "remote", managedSource, localPath: "/tmp/toolbar.png" },
  materializationStatus: "ready",
  uploadStatus: "idle",
};
const file = {
  uiId: "file",
  attachment: {
    label: "notes.md",
    path: "/work/notes.md",
    fsPath: "/work/notes.md",
    startLine: 2,
    endLine: 5,
    hostId: "remote",
  },
};
const pastedText = {
  id: "paste",
  attachment: {
    file: {
      label: "Pasted text.txt",
      path: "/profile/paste/pasted-text.txt",
      fsPath: "/profile/paste/pasted-text.txt",
    },
    hostId: "local",
    preview: "First words of the log",
    characterCount: 8_000,
  },
};
const richDraft: SavedComposerDraft = {
  prompt: "\n  See docs and [@notes](/work/notes.md)",
  images: [persistedImage],
  files: [file],
  pastedTexts: [pastedText],
  addedFiles: [
    { ...file, uiId: "added", attachment: { ...file.attachment, label: "reference.md" } },
  ],
  textSelections: {
    textAnnotations: [annotation],
    selectedTextAttachments: [{ id: "selection", text: "another\nselection" }],
  },
  reviewComments: [review],
  goalMode: true,
};

test("decodes each part and drops invalid entries without losing the rest of the draft", () => {
  expect(decodeComposerDraftMap(JSON.parse(JSON.stringify({ draft: richDraft })))).toEqual({
    draft: richDraft,
  });
  const mixed = {
    draft: {
      ...richDraft,
      images: [
        ...richDraft.images,
        { ...persistedImage, managedSource: "data:image/png;base64,abc" },
      ],
      files: [...richDraft.files, { uiId: "broken-file", attachment: { label: "missing a path" } }],
      pastedTexts: [...richDraft.pastedTexts, { id: "broken-paste", attachment: { preview: "" } }],
      reviewComments: [...richDraft.reviewComments, { ...review, position: { line: -1 } }],
      textSelections: {
        textAnnotations: [annotation, { ...annotation, source: { endOffset: 0 } }],
        selectedTextAttachments: [
          ...richDraft.textSelections.selectedTextAttachments,
          { text: "" },
        ],
      },
      goalMode: "true",
    },
    bad: { prompt: 42, textSelections: [], files: "invalid" },
  };
  expect(decodeComposerDraftMap(mixed)).toEqual({ draft: { ...richDraft, goalMode: false } });
});

test("keeps the whole draft under its aliases across Thread attachment and removes every alias when empty", () => {
  const pending = buildComposerDraftAliases("composer:pending", null, "session");
  const attached = buildComposerDraftAliases("composer:attached", "thread_1", "session");
  const drafts = writeComposerDraft({}, pending, richDraft);
  expect(readComposerDraft(drafts, attached)).toBe(richDraft);
  const backfilled = backfillComposerDraftAliases(drafts, attached);
  expect(attached.map((alias) => backfilled[alias])).toEqual(attached.map(() => richDraft));
  expect(backfillComposerDraftAliases(backfilled, attached)).toBe(backfilled);

  const other = { ...EMPTY_COMPOSER_DRAFT, goalMode: true };
  const conflicting = { ...drafts, "composer:attached": other };
  expect(readComposerDraft(conflicting, attached)).toBe(other);
  expect(backfillComposerDraftAliases(conflicting, attached)).toEqual({
    ...conflicting,
    "local:thread_1": other,
  });
  expect(writeComposerDraft(backfilled, [...pending, ...attached], EMPTY_COMPOSER_DRAFT)).toEqual(
    {},
  );
});

test("projects current annotation text and only restart-safe attachment descriptors", () => {
  const live = {
    images: [
      image,
      { ...image, id: "pending", materializationStatus: "pending" as const },
      { ...image, id: "image-playground:transient" },
      {
        ...image,
        id: "fileId",
        materialization: {
          hostId: "remote",
          fileId: "upload-only",
          localPath: null,
          managedSource: null,
        },
      },
    ],
    files: [{ ...file, attachment: { ...file.attachment, arbitraryBytes: "discard" } }],
    addedFiles: [],
    pastedTexts: [
      readyComposerPastedText(pastedText.id, pastedText.attachment),
      {
        id: "saving",
        status: "pending" as const,
        preview: "Half",
        characterCount: 6_000,
        text: "",
      },
    ],
    reviewComments: [review],
    textSelections: {
      ...richDraft.textSelections,
      activeAnnotationId: annotation.id,
      annotationMode: "edit" as const,
      annotationDraft: "   Edited question   ",
    },
    goalMode: true,
  };
  const projected = projectComposerDraftParts(live);
  expect(projected).toEqual({
    images: [persistedImage],
    files: [file],
    addedFiles: [],
    pastedTexts: [pastedText],
    reviewComments: [review],
    textSelections: {
      ...richDraft.textSelections,
      textAnnotations: [{ ...annotation, annotation: "Edited question" }],
    },
    goalMode: true,
  });
  const erasedComment = projectComposerDraftParts({
    ...live,
    textSelections: { ...live.textSelections, annotationDraft: " " },
  });
  expect(erasedComment.textSelections.textAnnotations[0]?.annotation).toBeUndefined();
  expect(changedComposerDraftParts(projected, erasedComment)).toEqual({
    textSelections: erasedComment.textSelections,
  });
  expect(changedComposerDraftParts(projected, projectComposerDraftParts(live))).toEqual({});
});

test("shows an unsent draft using the first available authored line or attachment name", () => {
  const excerpt = (draft: SavedComposerDraft) =>
    readSessionComposerDraftExcerpt({ "session:chat": draft, "session:other": richDraft }, "chat");
  expect(excerpt(richDraft)).toBe("See docs and [@notes](/work/notes.md)");
  expect(excerpt({ ...richDraft, prompt: "" })).toBe("First words of the log");
  const noPrompt = { ...richDraft, prompt: "", pastedTexts: [] };
  expect(excerpt(noPrompt)).toBe("My question");
  expect(
    excerpt({
      ...noPrompt,
      textSelections: {
        ...noPrompt.textSelections,
        textAnnotations: [{ ...annotation, annotation: " " }],
      },
    }),
  ).toBe("“selected reply”");
  expect(
    excerpt({
      ...noPrompt,
      textSelections: { ...noPrompt.textSelections, textAnnotations: [] },
    }),
  ).toBe("“another selection”");
  const noSelections = { ...noPrompt, textSelections: EMPTY_COMPOSER_DRAFT.textSelections };
  expect(excerpt(noSelections)).toBe("Add a test here");
  expect(excerpt({ ...noSelections, reviewComments: [] })).toBe("toolbar.png");
  expect(excerpt({ ...noSelections, reviewComments: [], images: [] })).toBe("notes.md");
  expect(excerpt({ ...EMPTY_COMPOSER_DRAFT, addedFiles: richDraft.addedFiles })).toBe(
    "reference.md",
  );

  expect(excerpt({ ...EMPTY_COMPOSER_DRAFT, goalMode: true })).toBeNull();
  expect(excerpt(EMPTY_COMPOSER_DRAFT)).toBeNull();
});

class MemoryTransport implements PersistedAtomTransport {
  snapshot: PersistedAtomSnapshot = { revision: 0, values: {} };
  readonly listeners = new Set<(event: PersistedAtomEvent) => void>();

  async readSnapshot(): Promise<PersistedAtomSnapshot> {
    return this.snapshot;
  }
  async mutate(mutation: PersistedAtomMutation): Promise<PersistedAtomEvent> {
    const event = {
      ...mutation,
      value: JSON.parse(JSON.stringify(mutation.value)) as unknown,
      revision: this.snapshot.revision + 1,
      originRendererId: "writer",
    };
    this.snapshot = {
      revision: event.revision,
      values: { ...this.snapshot.values, [event.key]: event.value },
    };
    for (const listener of this.listeners) listener(event);
    return event;
  }
  subscribe(listener: (event: PersistedAtomEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

const stores: MaitaiStore[] = [];

function createStore(transport: PersistedAtomTransport): MaitaiStore {
  const store = createMaitaiStore();
  stores.push(store);
  setMaitaiPersistenceTransport(store, transport);
  return store;
}

afterEach(() => {
  for (const store of stores.splice(0)) disposeMaitaiStore(store);
});

test("hydrates the whole draft from the same Profile transport in a fresh Maitai store", async () => {
  const transport = new MemoryTransport();
  const first = createStore(transport);
  const aliases = buildComposerDraftAliases("composer", "thread_1", "session");
  const draftAtom = getConcretePersistedAtom(first, composerDraftsAtom);
  expect(first.jotaiStore.get(draftAtom).status).toBe("loading");
  await preloadPersistedAtom(first, composerDraftsAtom);
  await first.jotaiStore.set(draftAtom, (current) =>
    writeComposerDraft(current, aliases, richDraft),
  );
  expect(transport.snapshot.values[COMPOSER_DRAFTS_STORAGE_KEY]).toHaveProperty("local:thread_1");
  disposeMaitaiStore(stores.pop()!);

  const reopened = createStore(transport);
  await preloadPersistedAtom(reopened, composerDraftsAtom);
  const loadable = reopened.jotaiStore.get(getConcretePersistedAtom(reopened, composerDraftsAtom));
  const restored = readComposerDraft(loadable.value, aliases);
  expect(restored).toEqual(richDraft);
  const restoredImages = restoreComposerImages(restored.images, 0);
  expect(restoredImages[0]?.src).toBe(managedSource);
  expect(buildComposerImagePromptInputs(restoredImages, "remote")).toEqual([
    { source: "/tmp/toolbar.png", caption: "toolbar.png" },
  ]);
});
