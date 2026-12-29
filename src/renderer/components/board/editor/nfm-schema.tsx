import { createSkillMentionInlineContentSpec } from "./skill-mention-chip";
import { skillBodyBlockTypes } from "../../../../shared/skill-document";
import {
  BlockNoteSchema,
  createStyleSpecFromTipTapMark,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from "@blocknote/core";
import { createReactInlineMathSpec, createReactMathBlockSpec } from "@blocknote/math-block";
import { Plugin } from "@tiptap/pm/state";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";
import { readPageTextFormat, type PageTextFormat } from "@/lib/page-text-formats";
import { editorCodeBlockOptions } from "./code-block-options";
import { createNfmCodeBlockSpec } from "./nfm-code-block-spec";
import { createAgentConfigInlineContentSpec } from "./agent-config-chip";
import { inlineImageInlineContentSpec } from "./inline-image-inline-content";
import { createAttachmentInlineContentSpec } from "./attachment-chip";
import { createCalloutBlock } from "./callout-block";
import { createPromptBlockSpec } from "./prompt-block";
import { createCanvasBlockSpec } from "./canvas-block";
import { createPageBlockSpec, createPageRefBlockSpec } from "./page-outliner-block";
import { createDateMentionInlineContentSpec } from "./date-mention-inline-content-spec";
import { createDatabaseViewRefBlockSpec } from "./database-view-ref-block";
import { createDatabaseBlockSpec } from "./database-block";
import { imageBlockSpec } from "./image-block";
import { createThreadMentionInlineContentSpec } from "./thread-mention-chip";
import { createPageMentionInlineContentSpec } from "./page-mention-inline-content";
import { createSyncedBlockRefBlockSpec } from "./synced-block-ref-block";
import { createReusableTemplateRefBlockSpec } from "./document-bearing-shell-block";
import { BLOCK_CHILDREN_RULES } from "../../../../shared/block-documents/block-children-policy";
import {
  mathBlockConfig,
  mathInlineContentConfig,
} from "../../../../shared/block-documents/blocknote-schema-config";

/**
 * Each mark answers only to its own chord. The marks' stock keys also fire with Shift held, which
 * would format text on chords the workbench uses.
 */
const pageTextFormatStyleSpec = (format: PageTextFormat) =>
  createStyleSpecFromTipTapMark(
    defaultStyleSpecs[format].implementation.mark.extend({
      addKeyboardShortcuts: () => ({}),
      addProseMirrorPlugins() {
        return [
          new Plugin({
            props: {
              handleKeyDown: (_view, event) =>
                readPageTextFormat(event, resolveCodexRendererCommandPlatform(), [format]) !==
                  null && this.editor.commands.toggleMark(this.name),
            },
          }),
        ];
      },
    }),
    "boolean",
  );

const pageTextFormatStyleSpecs = {
  bold: pageTextFormatStyleSpec("bold"),
  italic: pageTextFormatStyleSpec("italic"),
  underline: pageTextFormatStyleSpec("underline"),
  strike: pageTextFormatStyleSpec("strike"),
  code: pageTextFormatStyleSpec("code"),
} satisfies Record<PageTextFormat, unknown>;

export const nfmSchema = BlockNoteSchema.create({
  blockChildrenRules: BLOCK_CHILDREN_RULES,
  blockSpecs: {
    paragraph: defaultBlockSpecs.paragraph,
    heading: defaultBlockSpecs.heading,
    bulletListItem: defaultBlockSpecs.bulletListItem,
    numberedListItem: defaultBlockSpecs.numberedListItem,
    checkListItem: defaultBlockSpecs.checkListItem,
    toggleListItem: defaultBlockSpecs.toggleListItem,
    codeBlock: createNfmCodeBlockSpec(editorCodeBlockOptions),
    table: defaultBlockSpecs.table,
    quote: defaultBlockSpecs.quote,
    divider: defaultBlockSpecs.divider,
    image: imageBlockSpec(),
    callout: createCalloutBlock(),
    prompt: createPromptBlockSpec(),
    page: createPageBlockSpec(),
    database: createDatabaseBlockSpec(),
    canvas: createCanvasBlockSpec(),
    databaseViewRef: createDatabaseViewRefBlockSpec(),
    pageRef: createPageRefBlockSpec(),
    syncedBlockRef: createSyncedBlockRefBlockSpec(),
    templateRef: createReusableTemplateRefBlockSpec(),
    mathBlock: createReactMathBlockSpec(mathBlockConfig),
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    inlineImage: inlineImageInlineContentSpec,
    agentConfig: createAgentConfigInlineContentSpec(),
    attachment: createAttachmentInlineContentSpec(),
    skillMention: createSkillMentionInlineContentSpec(),
    dateMention: createDateMentionInlineContentSpec(),
    pageMention: createPageMentionInlineContentSpec(),
    threadMention: createThreadMentionInlineContentSpec(),
    math: createReactInlineMathSpec(mathInlineContentConfig),
  },
  styleSpecs: { ...defaultStyleSpecs, ...pageTextFormatStyleSpecs },
});

/** File drafts share Page block rendering but cannot create Library blocks or inline atoms. */
export const nfmFileSchema = BlockNoteSchema.create({
  blockChildrenRules: BLOCK_CHILDREN_RULES,
  blockSpecs: Object.fromEntries(
    skillBodyBlockTypes.map((type) => [type, nfmSchema.blockSpecs[type]]),
  ),
  inlineContentSpecs: defaultInlineContentSpecs,
  styleSpecs: {
    bold: pageTextFormatStyleSpecs.bold,
    italic: pageTextFormatStyleSpecs.italic,
    strike: pageTextFormatStyleSpecs.strike,
    code: pageTextFormatStyleSpecs.code,
  },
});
