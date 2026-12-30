import { getAppLocale, getIntl } from "@/lib/i18n";
import {
  useEffectEvent,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { BlockNoteEditor, type BlockNoteEditorOptions } from "@blocknote/core";
import { en, zh } from "@blocknote/core/locales";
import type { EditorSurfaceLease } from "@/lib/document-session-registry";
import { PAGE_DOCUMENT_TITLE_KEY } from "../../../../shared/block-documents/page-document";
import type { ContentEditLocation } from "@/lib/content-edit-issues";
import type { ContentRoutingContext } from "../../../../shared/content-routing-context";
import { contentRoutingContextKey } from "../../../../shared/content-routing-context";
import { createUuidV7 } from "../../../../shared/uuid-v7";
import { toast } from "@/components/ui/toast";
import { nfmFileSchema, nfmSchema } from "./nfm-schema";
import {
  createNfmEditorModeOptions,
  getNfmEditorInstanceKey,
  type NfmEditorSource,
} from "./nfm-editor-source";
import { createNfmEditorPlaceholders } from "./nfm-editor-placeholders";
import {
  createNfmEditorExtensions,
  createNfmPasteHandler,
  pasteNfmFileContent,
  NFM_DISABLED_EXTENSIONS,
} from "./nfm-editor-extensions";
import { createNfmLinkExtension } from "./nfm-link-extension";
import { LinkSiteIconSlots } from "./nfm-link-site-icons";
import { NFM_DROP_CURSOR_OPTIONS } from "./nfm-drop-indicator";
import { nfmFileDropCursorHooks } from "./nfm-desktop-file-drop";
import {
  NfmStructuralEditingController,
  type NfmStructuralEditingSession,
} from "./nfm-structural-editing-extension";
import type { CopiedSelectionPayload } from "./special-block-copy";

export interface NfmEditorCallbackPorts {
  readonly uploadFile: NonNullable<BlockNoteEditorOptions<any, any, any>["uploadFile"]>;
  readonly resolveFileUrl: NonNullable<BlockNoteEditorOptions<any, any, any>["resolveFileUrl"]>;
  readonly resolveCopiedFileReferences: (
    payload: CopiedSelectionPayload,
  ) => Promise<CopiedSelectionPayload> | null;
}

export interface NfmEditorOwnerInput {
  readonly pageId?: string;
  readonly source: NfmEditorSource;
  readonly routingContext: ContentRoutingContext;
  readonly editorInstanceKey: string;
  readonly libraryId?: string;
  readonly placeholder?: string;
  readonly editorSession?: EditorSurfaceLease;
}

/** Every captured document/history authority participates in owner replacement. */
function ownerIdentity(input: NfmEditorOwnerInput): string {
  return JSON.stringify([
    input.editorInstanceKey,
    getNfmEditorInstanceKey({ source: input.source, routingContext: input.routingContext }),
    input.source.storeEpoch,
    input.source.clientSessionId,
    input.libraryId ?? input.editorSession?.descriptor.libraryId,
  ]);
}

function validateRetainedAuthority(input: NfmEditorOwnerInput): void {
  const descriptor = input.editorSession?.descriptor;
  if (
    descriptor &&
    (descriptor.documentId !== input.source.documentId ||
      descriptor.generation !== input.source.generation ||
      descriptor.storeEpoch !== input.source.storeEpoch ||
      contentRoutingContextKey(descriptor.routingContext) !==
        contentRoutingContextKey(input.routingContext) ||
      (input.libraryId !== undefined && input.libraryId !== descriptor.libraryId))
  )
    throw new Error("A retained editor cannot change its Document or history authority.");
}

/** Editor and command-history lifetime; React views only bind replaceable callbacks. */
export class NfmEditorOwner {
  readonly editor: BlockNoteEditor<
    typeof nfmSchema.blockSchema,
    typeof nfmSchema.inlineContentSchema
  >;
  readonly controller: NfmStructuralEditingController;
  readonly structuralSession: NfmStructuralEditingSession;
  /** Where this editor's link icons are drawn; the editor's views render into them. */
  readonly linkSiteIcons = new LinkSiteIconSlots();
  private callbacks: NfmEditorCallbackPorts | null = null;
  private disposePromise: Promise<void> | null = null;
  private retired = false;

  constructor(private readonly input: NfmEditorOwnerInput) {
    validateRetainedAuthority(input);
    const file = input.source.kind === "markdown-file";
    const controller = new NfmStructuralEditingController();
    this.controller = controller;
    const pasteHandler = createNfmPasteHandler({
      onStructuralClaimPaste: ({ descriptor, portableBlocks }) =>
        controller.current?.handleStructuralClaimPaste(descriptor, portableBlocks) ?? false,
      onStructuralPaste: (envelope) => {
        const session = controller.current;
        if (session) return session.handlePaste(envelope);
        if (
          envelope.libraryId !== input.libraryId ||
          envelope.storeEpoch !== input.source.storeEpoch
        )
          return false;
        toast.danger(
          getIntl().formatMessage({
            id: "editor.nfmEditorOwner.pastePreparing",
            defaultMessage: "This structural content is still preparing. Try pasting again.",
          }),
        );
        return true;
      },
      onStructuralBlockPaste: (blocks) => controller.current?.handleBlockPaste(blocks) ?? false,
      shouldHandleStructuralBlockPaste: () => controller.current?.hasTypedOwnerSelection() ?? false,
    });
    const options = createNfmEditorModeOptions(input.source, {
      schema: file ? (nfmFileSchema as unknown as typeof nfmSchema) : nfmSchema,
      generateBlockId: createUuidV7,
      tabBehavior: "prefer-indent" as const,
      dropCursor: file
        ? NFM_DROP_CURSOR_OPTIONS
        : { ...NFM_DROP_CURSOR_OPTIONS, hooks: nfmFileDropCursorHooks },
      ...(file
        ? { trailingBlock: false }
        : {
            uploadFile: (asset: File) => this.requireCallbacks().uploadFile(asset),
            resolveFileUrl: (url: string) => this.requireCallbacks().resolveFileUrl(url),
          }),
      pasteHandler: file ? pasteNfmFileContent : pasteHandler,
      tables: {
        headers: !file,
        cellBackgroundColor: !file,
        cellTextColor: false,
        splitCells: false,
      },
      // Page bodies own desktop file drops (see nfm-desktop-file-drop); Nodex has no file Block.
      disableExtensions: [...NFM_DISABLED_EXTENSIONS, "link", ...(file ? [] : ["dropFile"])],
      extensions: createNfmEditorExtensions({
        file,
        resolveCopiedFileReferences: (payload) =>
          this.callbacks?.resolveCopiedFileReferences(payload) ?? null,
        onStructuralClipboard: (action, { rootBlockIds, presentation, writeClaim }) =>
          controller.current?.handleClipboard(action, rootBlockIds, presentation, writeClaim) ??
          false,
        onStructuralClipboardUnavailable: () =>
          toast.danger(
            getIntl().formatMessage({
              id: "editor.nfmEditorOwner.structuralEditingInitializing",
              defaultMessage: "Structural editing is initializing. Try the action again.",
            }),
          ),
      }),
      _tiptapOptions: { extensions: [createNfmLinkExtension(this.linkSiteIcons)] },
    });
    const historyScope =
      input.editorSession?.descriptor ??
      (input.libraryId
        ? {
            libraryId: input.libraryId,
            routingContext: input.routingContext,
            storeEpoch: input.source.storeEpoch,
          }
        : undefined);
    const pageId = input.editorSession?.descriptor.ownerBlockId ?? input.pageId;
    const locate = (): ContentEditLocation | null =>
      historyScope && pageId
        ? {
            libraryId: historyScope.libraryId,
            routingContext: historyScope.routingContext,
            target: { kind: "page", pageId },
            label:
              input.source.fragment.doc?.share.get(PAGE_DOCUMENT_TITLE_KEY)?.toString().trim() ||
              getIntl().formatMessage({
                id: "editor.nfmEditorOwner.untitledPage",
                defaultMessage: "Untitled Page",
              }),
          }
        : null;
    const createEditor = () => {
      // The dictionary and placeholders belong to the retained editor's creation options.
      const dictionary = getAppLocale() === "zh-CN" ? zh : en;
      const editor = BlockNoteEditor.create({
        ...options,
        dictionary: {
          ...dictionary,
          placeholders: {
            ...dictionary.placeholders,
            ...createNfmEditorPlaceholders(input.placeholder),
          },
        },
      });
      try {
        controller.attachEditor(editor, historyScope, locate);
        return editor;
      } catch (error) {
        // A failed initialization never enters the retained editor cache.
        void controller
          .dispose()
          .catch(() => undefined)
          .finally(() => editor._tiptapEditor.destroy());
        throw error;
      }
    };
    this.editor =
      input.editorSession?.getOrCreateEditor(ownerIdentity(input), createEditor) ?? createEditor();
    this.structuralSession = controller.attachEditor(this.editor, historyScope, locate);
  }

  getActiveStructuralSession(): NfmStructuralEditingSession | null {
    return this.controller.current;
  }

  get closed(): boolean {
    return this.retired;
  }

  assertIdentity(input: NfmEditorOwnerInput): void {
    if (this.retired || ownerIdentity(input) !== ownerIdentity(this.input))
      throw new Error("A retained editor cannot change its Document or history authority.");
  }

  bindCallbacks(callbacks: NfmEditorCallbackPorts): () => void {
    if (this.retired) return () => undefined;
    this.callbacks = callbacks;
    return () => {
      if (this.callbacks === callbacks) this.callbacks = null;
    };
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.retired = true;
    this.callbacks = null;
    this.disposePromise = this.controller.dispose().finally(() => {
      // Retained surfaces destroy their editor after all retained resources close.
      if (!this.input.editorSession) this.editor._tiptapEditor.destroy();
    });
    return this.disposePromise;
  }

  private requireCallbacks(): NfmEditorCallbackPorts {
    if (!this.callbacks) throw new Error("The editor view is not active");
    return this.callbacks;
  }
}

/** Acquire only after commit, so abandoned renders cannot register history or editors. */
export function NfmEditorOwnerBoundary({
  input,
  children,
}: {
  readonly input: NfmEditorOwnerInput;
  readonly children: (owner: NfmEditorOwner) => ReactNode;
}) {
  return (
    <CommittedNfmEditorOwnerBoundary key={ownerIdentity(input)} input={input}>
      {children}
    </CommittedNfmEditorOwnerBoundary>
  );
}

interface NfmEditorBinding {
  readonly owner: NfmEditorOwner;
  readonly editorSession: EditorSurfaceLease | undefined;
}

/** Publishes the resource acquired after commit, with a fresh owner for StrictMode remounts. */
function createCommittedEditorBinding() {
  let binding: NfmEditorBinding | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: NfmEditorBinding | null) => {
    binding = next;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => binding,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    acquire: (input: NfmEditorOwnerInput) => {
      validateRetainedAuthority(input);
      const { editorSession } = input;
      const create = () => new NfmEditorOwner(input);
      const owner =
        editorSession?.getOrCreateRetainedResource("nfm-editor-owner", create) ?? create();
      owner.assertIdentity(input);
      publish({ owner, editorSession });
      return () => {
        publish(null);
        if (editorSession) return;
        void owner.dispose().catch((error: unknown) => console.error("[nfm-editor:close]", error));
      };
    },
  };
}

function CommittedNfmEditorOwnerBoundary({
  input,
  children,
}: {
  readonly input: NfmEditorOwnerInput;
  readonly children: (owner: NfmEditorOwner) => ReactNode;
}) {
  const readInput = useEffectEvent(() => input);
  const [resource] = useState(createCommittedEditorBinding);
  const binding = useSyncExternalStore(
    resource.subscribe,
    resource.getSnapshot,
    resource.getSnapshot,
  );
  const { editorSession } = input;
  useLayoutEffect(
    () => resource.acquire({ ...readInput(), editorSession }),
    [resource, editorSession],
  );
  if (!binding || binding.editorSession !== editorSession || binding.owner.closed) return null;
  return children(binding.owner);
}
