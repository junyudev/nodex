import { z } from "zod";
import type { RuntimePlatform } from "./runtime-platform";

export type BrowserAnnotationAnchorKind = "element" | "text" | "region";

export const BROWSER_ANNOTATION_DESIGN_PROPERTIES = [
  "color",
  "backgroundColor",
  "fontSize",
  "borderRadius",
  "opacity",
] as const;

export type BrowserAnnotationDesignProperty = (typeof BROWSER_ANNOTATION_DESIGN_PROPERTIES)[number];

export interface BrowserAnnotationComputedStyle {
  color: string;
  backgroundColor: string;
  fontSize: string;
  borderRadius: string;
  opacity: string;
}

export interface BrowserAnnotationDesignChange {
  anchorId: string;
  property: BrowserAnnotationDesignProperty;
  before: string;
  after: string;
}

export interface BrowserAnnotationTextLocator {
  kind: "dom" | "form-control";
  selector: string;
  shadowHosts: string[];
  startOffset: number;
  endOffset: number;
  direction: "forward" | "backward";
  rangeText: string;
}
export interface BrowserAnnotationScrollContainer {
  selector: string;
  shadowHosts: string[];
  scrollLeft: number;
  scrollTop: number;
}
export interface BrowserAnnotationAnchor {
  id: string;
  kind: BrowserAnnotationAnchorKind;
  pageUrl: string;
  frameUrl?: string;
  framePath?: string[];
  elementPath?: string;
  selector?: string;
  shadowHosts?: string[];
  textLocator?: BrowserAnnotationTextLocator;
  selectedText?: string;
  role?: string;
  name?: string;
  isFixed?: boolean;
  documentScroll?: { x: number; y: number };
  frameOffset?: { x: number; y: number };
  frameScale?: { x: number; y: number };
  scrollContainers?: BrowserAnnotationScrollContainer[];
  textExcerpt?: string;
  nearbyText?: string;
  computedStyle?: BrowserAnnotationComputedStyle;
  viewportSize?: {
    width: number;
    height: number;
  };
  rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

/** What a page has to know to take notes. Its documents don't pass it on: each one is told anew. */
export interface BrowserAnnotatingState {
  readonly enabled: boolean;
  /** Who hears about what gets picked. */
  readonly sessionId: string;
  readonly selectionMode: "inspect" | "region";
  /** The keys that turn annotating on and off. */
  readonly shortcuts?: { readonly bindings: string[]; readonly platform: RuntimePlatform };
  /** What the note that is being written is about. */
  readonly targets?: readonly BrowserAnnotationAnchor[];
  /** A change that this note asks for, to be seen at its target. */
  readonly designPreview?: BrowserAnnotationDesignChange | null;
}

export interface BrowserAnnotationSelectionEvent {
  sessionId: string;
  multiSelect: boolean;
  anchor: BrowserAnnotationAnchor;
}

export interface BrowserAnnotationRoutedSelectionEvent {
  browserConversationId: string;
  browserViewScopeId: string;
  browserTabId: string;
  selection: BrowserAnnotationSelectionEvent;
}

export interface BrowserAnnotationAnchorUpdateEvent {
  sessionId: string;
  anchor: BrowserAnnotationAnchor;
}

export interface BrowserAnnotationRoutedAnchorUpdateEvent {
  browserConversationId: string;
  browserViewScopeId: string;
  browserTabId: string;
  update: BrowserAnnotationAnchorUpdateEvent;
}

export interface BrowserAnnotationAttachmentEvidence {
  attachmentId: string;
  mimeType: "image/png" | "image/jpeg";
  source: string;
  width: number;
  height: number;
}

export interface BrowserAnnotationAttachment {
  schemaVersion: 1;
  id: string;
  browserTabId: string;
  createdAt: number;
  intent?: "comment" | "designChange";
  designChanges?: BrowserAnnotationDesignChange[];
  note: string;
  pageTitle: string;
  pageUrl: string;
  anchors: BrowserAnnotationAnchor[];
  evidence?: BrowserAnnotationAttachmentEvidence;
  number?: number;
  evidenceState?: "pending" | "ready" | "failed";
  evidenceError?: string;
  deliveryState?: "saved" | "sending";
}

const FiniteCoordinateSchema = z.number().finite().min(-100_000).max(100_000);
const BoundedStyleValueSchema = z.string().max(512);

export const BrowserAnnotationDesignPropertySchema = z.enum(BROWSER_ANNOTATION_DESIGN_PROPERTIES);

export const BrowserAnnotationComputedStyleSchema = z
  .object({
    color: BoundedStyleValueSchema,
    backgroundColor: BoundedStyleValueSchema,
    fontSize: BoundedStyleValueSchema,
    borderRadius: BoundedStyleValueSchema,
    opacity: BoundedStyleValueSchema,
  })
  .strict() satisfies z.ZodType<BrowserAnnotationComputedStyle>;

const AnnotationSelectorSchema = z.string().max(8192);
const AnnotationShadowHostsSchema = z.array(AnnotationSelectorSchema).max(32);
const AnnotationPointSchema = z
  .object({ x: FiniteCoordinateSchema, y: FiniteCoordinateSchema })
  .strict();
export const BrowserAnnotationTextLocatorSchema = z
  .object({
    kind: z.enum(["dom", "form-control"]),
    selector: AnnotationSelectorSchema,
    shadowHosts: AnnotationShadowHostsSchema,
    startOffset: z.number().int().nonnegative().max(10_000_000),
    endOffset: z.number().int().nonnegative().max(10_000_000),
    direction: z.enum(["forward", "backward"]),
    rangeText: z.string().max(2048),
  })
  .strict() satisfies z.ZodType<BrowserAnnotationTextLocator>;
export const BrowserAnnotationAnchorSchema = z
  .object({
    id: z.string().min(1).max(512),
    kind: z.enum(["element", "text", "region"]),
    pageUrl: z.string().max(16_384),
    frameUrl: z.string().max(16_384).optional(),
    framePath: z.array(z.string().max(8_192)).max(16).optional(),
    elementPath: z.string().max(8_192).optional(),
    selector: AnnotationSelectorSchema.optional(),
    shadowHosts: AnnotationShadowHostsSchema.optional(),
    textLocator: BrowserAnnotationTextLocatorSchema.optional(),
    selectedText: z.string().max(2048).optional(),
    role: z.string().max(512).optional(),
    name: z.string().max(2048).optional(),
    isFixed: z.boolean().optional(),
    documentScroll: AnnotationPointSchema.optional(),
    frameOffset: AnnotationPointSchema.optional(),
    frameScale: AnnotationPointSchema.optional(),
    scrollContainers: z
      .array(
        z
          .object({
            selector: AnnotationSelectorSchema,
            shadowHosts: AnnotationShadowHostsSchema,
            scrollLeft: FiniteCoordinateSchema,
            scrollTop: FiniteCoordinateSchema,
          })
          .strict(),
      )
      .max(32)
      .optional(),
    textExcerpt: z.string().max(2_048).optional(),
    nearbyText: z.string().max(2_048).optional(),
    computedStyle: BrowserAnnotationComputedStyleSchema.optional(),
    viewportSize: z
      .object({
        width: z.number().finite().positive().max(100_000),
        height: z.number().finite().positive().max(100_000),
      })
      .strict()
      .optional(),
    rect: z
      .object({
        x: FiniteCoordinateSchema,
        y: FiniteCoordinateSchema,
        width: FiniteCoordinateSchema.nonnegative().max(100_000),
        height: FiniteCoordinateSchema.nonnegative().max(100_000),
      })
      .strict(),
  })
  .strict() satisfies z.ZodType<BrowserAnnotationAnchor>;

export const BrowserAnnotationSelectionEventSchema = z
  .object({
    sessionId: z.string().min(1).max(512),
    multiSelect: z.boolean(),
    anchor: BrowserAnnotationAnchorSchema,
  })
  .strict() satisfies z.ZodType<BrowserAnnotationSelectionEvent>;

export const BrowserAnnotationAnchorUpdateEventSchema = z
  .object({
    sessionId: z.string().min(1).max(512),
    anchor: BrowserAnnotationAnchorSchema,
  })
  .strict() satisfies z.ZodType<BrowserAnnotationAnchorUpdateEvent>;

export const BrowserAnnotationDesignChangeSchema = z
  .object({
    anchorId: z.string().min(1).max(512),
    property: BrowserAnnotationDesignPropertySchema,
    before: BoundedStyleValueSchema,
    after: BoundedStyleValueSchema,
  })
  .strict() satisfies z.ZodType<BrowserAnnotationDesignChange>;

export const BrowserAnnotationAttachmentSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().min(1).max(512),
    browserTabId: z.string().min(1).max(512),
    createdAt: z.number().int().nonnegative(),
    intent: z.enum(["comment", "designChange"]).default("comment"),
    designChanges: z.array(BrowserAnnotationDesignChangeSchema).max(32).optional(),
    note: z.string().max(10_000),
    pageTitle: z.string().max(2_048),
    pageUrl: z.string().max(16_384),
    anchors: z.array(BrowserAnnotationAnchorSchema).min(1).max(32),
    number: z.number().int().positive().optional(),
    evidenceState: z.enum(["pending", "ready", "failed"]).optional(),
    evidenceError: z.string().max(2048).optional(),
    deliveryState: z.enum(["saved", "sending"]).optional(),
    evidence: z
      .object({
        attachmentId: z.string().min(1).max(512),
        mimeType: z.enum(["image/png", "image/jpeg"]),
        source: z.string().min(1).max(16_384),
        width: z.number().int().positive().max(16_384),
        height: z.number().int().positive().max(16_384),
      })
      .strict()
      .optional(),
  })
  .strict() satisfies z.ZodType<BrowserAnnotationAttachment>;

export const BROWSER_ANNOTATIONS_ADDITIONAL_CONTEXT_KEY = "browser-annotations";

function formatAnchorForPrompt(anchor: BrowserAnnotationAnchor, index: number): string {
  const label = `${index + 1}. ${anchor.kind}`;
  const target =
    anchor.textExcerpt?.trim() ||
    anchor.selector?.trim() ||
    `rect(${anchor.rect.x}, ${anchor.rect.y}, ${anchor.rect.width}, ${anchor.rect.height})`;
  return [
    `${label}: ${target}`,
    `Frame: ${anchor.framePath?.length ? anchor.framePath.join(" → ") : "top"}`,
    ...(anchor.frameUrl ? [`Frame URL: ${anchor.frameUrl}`] : []),
    ...(anchor.selector
      ? [`Target selector: ${[...(anchor.shadowHosts ?? []), anchor.selector].join(" >>> ")}`]
      : []),
    ...(anchor.elementPath ? [`Target path: ${anchor.elementPath}`] : []),
    ...(anchor.role ? [`Target role: ${anchor.role}`] : []),
    ...(anchor.name ? [`Target name: ${anchor.name}`] : []),
    ...(anchor.selectedText ? [`Selected text: ${anchor.selectedText}`] : []),
    ...(anchor.nearbyText ? [`Nearby text: ${anchor.nearbyText}`] : []),
  ].join("\n");
}

export function serializeBrowserAnnotationAttachmentForPrompt(
  attachment: BrowserAnnotationAttachment,
): string {
  const parsed = BrowserAnnotationAttachmentSchema.parse(attachment);
  const heading = parsed.pageTitle.trim() || parsed.pageUrl;
  const note = parsed.note.trim();
  return [
    `[Browser ${parsed.intent === "designChange" ? "design change" : "annotation"}: ${heading}]`,
    `URL: ${parsed.pageUrl}`,
    ...parsed.anchors.map(formatAnchorForPrompt),
    ...(parsed.designChanges?.flatMap((change) => [
      `Design property: ${change.property}`,
      `Before: ${change.before}`,
      `After: ${change.after}`,
    ]) ?? []),
    ...(note ? [`Comment: ${note}`] : []),
    ...(parsed.evidence ? [`Screenshot evidence: ${parsed.evidence.attachmentId}`] : []),
  ].join("\n");
}

export function serializeBrowserAnnotationAttachmentsForAdditionalContext(
  attachments: readonly BrowserAnnotationAttachment[],
): string {
  return JSON.stringify({
    schemaVersion: 1,
    attachments: attachments.map((attachment) =>
      BrowserAnnotationAttachmentSchema.parse(attachment),
    ),
  });
}

/** A stable composer destination, independent of whether its first Thread exists. */
export function resolveBrowserAnnotationDestination(input: {
  sessionId?: string | null;
  threadId?: string | null;
  projectDraft?: { projectId: string; draftId: string } | null;
}): string | null {
  if (input.projectDraft)
    return `project-draft:${input.projectDraft.projectId}:${input.projectDraft.draftId}`;
  if (input.sessionId) return `session:${input.sessionId}`;
  if (input.threadId) return `thread:${input.threadId}`;
  return null;
}

export interface BrowserSavedAnnotation extends BrowserAnnotationAttachment {
  number: number;
  destination: string;
  evidenceState: "pending" | "ready" | "failed";
  evidenceError?: string;
  deliveryState?: "saved" | "sending";
}

export const BrowserAnnotationSaveSchema = z
  .object({
    editorId: z.string().min(1).max(512),
    deliveryState: z.enum(["saved", "sending"]).optional(),
    annotationId: z.string().min(1).max(512).optional(),
    sessionId: z.string().min(1).max(512),
    destination: z.string().min(1).max(512),
    pageUrl: z.string().max(16_384),
    note: z.string().max(10_000),
    intent: z.enum(["comment", "designChange"]),
    designChanges: z.array(BrowserAnnotationDesignChangeSchema).max(32),
    anchors: z.array(BrowserAnnotationAnchorSchema).min(1).max(32),
  })
  .strict();
export type BrowserAnnotationSave = z.infer<typeof BrowserAnnotationSaveSchema>;
