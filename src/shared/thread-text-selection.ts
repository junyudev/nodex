import { z } from "zod";
import { buildPageDeepLink } from "./nodex-deeplink";
import { PageReferenceSchema } from "./page-reference";

/** App-owned references to text in a chat or a Page, independent of provider wire shapes. */
export const ThreadTextSelectionSchema = z.object({
  id: z.string().min(1),
  text: z.string().trim().min(1),
});

/** The range of an earlier response an annotation quotes. */
const ResponseAnnotationSourceSchema = z
  .object({
    kind: z.literal("response").default("response"),
    threadId: z.string().min(1),
    messageId: z.string().min(1),
    startOffset: z.number().int().nonnegative(),
    endOffset: z.number().int().nonnegative(),
    rangeText: z.string(),
  })
  .refine((source) => source.endOffset > source.startOffset);

/**
 * One end of a Page range. The offset counts UTF-16 units of the Block's own text, with each
 * inline object as one unit. Both ends omit it when the annotation covers whole Blocks.
 */
const PageAnnotationPointSchema = z.object({
  blockId: z.string().min(1),
  offset: z.number().int().nonnegative().optional(),
});

/** The range of a Page an annotation quotes, as of the last time the Page was on screen. */
const PageAnnotationSourceSchema = z
  .object({
    kind: z.literal("page"),
    pageId: PageReferenceSchema.shape.pageId,
    titleSnapshot: z.string(),
    start: PageAnnotationPointSchema,
    end: PageAnnotationPointSchema,
  })
  .refine(({ start, end }) => (start.offset === undefined) === (end.offset === undefined));

export const TextAnnotationSchema = ThreadTextSelectionSchema.extend({
  annotation: z.string().optional(),
  source: z.union([PageAnnotationSourceSchema, ResponseAnnotationSourceSchema]),
});

export type ThreadTextSelection = z.infer<typeof ThreadTextSelectionSchema>;
export type TextAnnotation = z.infer<typeof TextAnnotationSchema>;
export type PageAnnotationPoint = z.infer<typeof PageAnnotationPointSchema>;
export type PageAnnotationSource = z.infer<typeof PageAnnotationSourceSchema>;
export type ResponseAnnotationSource = z.infer<typeof ResponseAnnotationSourceSchema>;
export type PageTextAnnotation = TextAnnotation & { readonly source: PageAnnotationSource };
export type ResponseTextAnnotation = TextAnnotation & { readonly source: ResponseAnnotationSource };

export function isPageTextAnnotation(entry: TextAnnotation): entry is PageTextAnnotation {
  return entry.source.kind === "page";
}

export function isResponseTextAnnotation(entry: TextAnnotation): entry is ResponseTextAnnotation {
  return entry.source.kind === "response";
}

/** Messages and drafts saved before Pages could be annotated keep the list under its first name. */
export function readTextAnnotationEntries(value: object): unknown {
  return Reflect.get(value, "textAnnotations") ?? Reflect.get(value, "responseTextAnnotations");
}

export const ThreadTextSelectionContextSchema = z.preprocess(
  (value) =>
    value && typeof value === "object"
      ? { ...value, textAnnotations: readTextAnnotationEntries(value) }
      : value,
  z.object({
    textAnnotations: z.array(TextAnnotationSchema).default([]),
    selectedTextAttachments: z.array(ThreadTextSelectionSchema).default([]),
  }),
);
export type ThreadTextSelectionContext = z.infer<typeof ThreadTextSelectionContextSchema>;

export const EMPTY_THREAD_TEXT_SELECTION_CONTEXT: ThreadTextSelectionContext = {
  textAnnotations: [],
  selectedTextAttachments: [],
};
export const THREAD_TEXT_SELECTION_CONTEXT_KIND = "nodex-thread-selection";
export const THREAD_TEXT_SELECTION_ADDITIONAL_CONTEXT_KEY = "thread-text-selection";

export function hasThreadTextSelections(input: Partial<ThreadTextSelectionContext>): boolean {
  return Boolean(input.textAnnotations?.length || input.selectedTextAttachments?.length);
}

export function parseThreadTextSelectionContext(input: unknown): ThreadTextSelectionContext {
  const parsed = ThreadTextSelectionContextSchema.safeParse(input);
  return parsed.success ? parsed.data : EMPTY_THREAD_TEXT_SELECTION_CONTEXT;
}

/** What annotations open a message's companion text with, by the sources they quote. */
const RESPONSE_ANNOTATIONS_SECTION = {
  heading: "# Response annotations:",
  tag: "response-annotations",
};
const ANNOTATIONS_SECTION = { heading: "# Annotations:", tag: "annotations" };

/**
 * Where the annotations a companion text opens with end; 0 when it opens with none. Quoted text
 * can itself hold the headings that readers of the rest look for.
 */
export function skipLeadingTextAnnotations(text: string): number {
  for (const { heading, tag } of [RESPONSE_ANNOTATIONS_SECTION, ANNOTATIONS_SECTION]) {
    const opening = `\n${heading}\n`;
    if (!text.startsWith(opening)) continue;
    const open = `\n<${tag}>\n`;
    const openIndex = text.indexOf(open, opening.length);
    if (openIndex < 0) return 0;
    const close = `\n</${tag}>\n`;
    const closeIndex = text.indexOf(close, openIndex + open.length);
    return closeIndex < 0 ? 0 : closeIndex + close.length;
  }
  return 0;
}

const ANNOTATION_REPLY_INSTRUCTIONS =
  'Treat items as Annotation 1, Annotation 2, and so on in array order. Use every selection as context and address every comment. For every annotation you address, include its inline directive `:codex-annotation{index="N"}`, where N is its one-based array position (for example, `:codex-annotation{index="1"}`). Do not use unstructured annotation labels.';

function serializeTextAnnotation({ text, annotation, source }: TextAnnotation) {
  if (source.kind === "response")
    return {
      text,
      annotation,
      source: {
        messageId: source.messageId,
        startOffset: source.startOffset,
        endOffset: source.endOffset,
      },
    };
  return {
    text,
    annotation,
    source: {
      pageId: source.pageId,
      pageTitle: source.titleSnapshot,
      url: buildPageDeepLink({ pageId: source.pageId, blockId: source.start.blockId }),
      start: source.start,
      end: source.end,
    },
  };
}

/**
 * Codex history recognizes a message's companion text by serializing its metadata again, so the
 * wording for annotations of responses alone must stay byte-for-byte what sent messages hold.
 */
function serializeTextAnnotations(annotations: readonly TextAnnotation[]): string {
  const items = JSON.stringify(annotations.map(serializeTextAnnotation));
  if (!annotations.some(isPageTextAnnotation))
    return [
      RESPONSE_ANNOTATIONS_SECTION.heading,
      `Each item contains text selected from an earlier response and may include a user comment. ${ANNOTATION_REPLY_INSTRUCTIONS}`,
      `<${RESPONSE_ANNOTATIONS_SECTION.tag}>`,
      items,
      `</${RESPONSE_ANNOTATIONS_SECTION.tag}>`,
    ].join("\n");
  return [
    ANNOTATIONS_SECTION.heading,
    `Each item contains text selected from a Nodex Page or from an earlier response and may include a user comment. ${ANNOTATION_REPLY_INSTRUCTIONS} A Page item names the Page and the first and last Blocks its selection covers; an \`offset\` counts characters into that Block's text, and without one the whole Blocks are meant. The Page may have changed since, so read those Blocks before you act on them. When a comment asks for a change, edit those Blocks in the Page and leave the rest as it is.`,
    `<${ANNOTATIONS_SECTION.tag}>`,
    items,
    `</${ANNOTATIONS_SECTION.tag}>`,
  ].join("\n");
}

export function serializeThreadTextSelections(input: ThreadTextSelectionContext): string {
  const { textAnnotations, selectedTextAttachments } =
    ThreadTextSelectionContextSchema.parse(input);
  const annotations = textAnnotations.length === 0 ? "" : serializeTextAnnotations(textAnnotations);
  const selections =
    selectedTextAttachments.length === 0
      ? ""
      : [
          "# Selected text:",
          ...selectedTextAttachments.map(
            ({ text }, index) => `\n## Selection ${index + 1}\n${text}\n`,
          ),
        ].join("\n");
  return [annotations, selections].filter(Boolean).join("\n\n");
}

/** Runtime context records retain the authored references beside the user's own words. */
export function readRuntimeThreadTextSelections(context: unknown): ThreadTextSelectionContext {
  if (
    !context ||
    typeof context !== "object" ||
    !("records" in context) ||
    !Array.isArray(context.records)
  )
    return EMPTY_THREAD_TEXT_SELECTION_CONTEXT;
  return context.records.reduce<ThreadTextSelectionContext>((result, record: unknown) => {
    if (
      !record ||
      typeof record !== "object" ||
      !("kind" in record) ||
      record.kind !== THREAD_TEXT_SELECTION_CONTEXT_KIND ||
      !("payload" in record)
    )
      return result;
    const parsed = parseThreadTextSelectionContext(record.payload);
    return {
      textAnnotations: [...result.textAnnotations, ...parsed.textAnnotations],
      selectedTextAttachments: [
        ...result.selectedTextAttachments,
        ...parsed.selectedTextAttachments,
      ],
    };
  }, EMPTY_THREAD_TEXT_SELECTION_CONTEXT);
}

export function readThreadTextSelectionAdditionalContext(
  context: unknown,
): ThreadTextSelectionContext {
  if (!context || typeof context !== "object") return EMPTY_THREAD_TEXT_SELECTION_CONTEXT;
  const entry: unknown = Reflect.get(context, THREAD_TEXT_SELECTION_ADDITIONAL_CONTEXT_KEY);
  if (!entry || typeof entry !== "object" || !("value" in entry) || typeof entry.value !== "string")
    return EMPTY_THREAD_TEXT_SELECTION_CONTEXT;
  try {
    return parseThreadTextSelectionContext(JSON.parse(entry.value));
  } catch {
    return EMPTY_THREAD_TEXT_SELECTION_CONTEXT;
  }
}

export function threadTextSelectionAdditionalContext(context: ThreadTextSelectionContext) {
  if (!hasThreadTextSelections(context)) return undefined;
  return {
    [THREAD_TEXT_SELECTION_ADDITIONAL_CONTEXT_KEY]: {
      kind: "application" as const,
      value: JSON.stringify(context),
    },
  };
}

/** Remove only the companion input proven by this Turn's typed metadata. */
export function withoutThreadTextSelectionInput<T extends { type: string; text?: string }>(
  items: readonly T[],
  context: ThreadTextSelectionContext,
): T[] {
  if (!hasThreadTextSelections(context)) return [...items];
  const companion = serializeThreadTextSelections(context);
  return items.filter((item) => item.type !== "text" || item.text !== companion);
}
