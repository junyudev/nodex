import { getIntl, useIntl } from "@/lib/i18n";
import { dictationErrorMessage } from "@/features/dictation/dictation-errors";
import { showDictationStartError } from "@/features/dictation/microphone-failure-toast";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckmarkIcon, DictationMicrophoneIcon, DeleteIcon } from "@/components/shared/icons";
import { toast } from "@/components/ui/toast";
import { APP_SHELL_FLOATING_UI_LAYER_CLASS } from "@/lib/app-shell-layers";
import type { TextAnnotation } from "../../../../shared/thread-text-selection";
import type { useThreadTextSelectionDraft } from "../thread-text-selection-draft";
import {
  intersectSelectionRect,
  readVisibleSelectionRect,
  readSelectionVisibleBounds,
} from "./thread-text-selection-dom";
import { useComposerDictation } from "./composer/use-composer-dictation";

type Controller = ReturnType<typeof useThreadTextSelectionDraft>;

/** What a surface knows about the annotations drawn over it. */
export interface TextAnnotationSurface {
  /** Whether this surface is where the annotation's quote is read. */
  readonly owns: (annotation: TextAnnotation) => boolean;
  /** Where the quote stands now, or null while there is nothing to point at. */
  readonly locate: (root: HTMLElement, annotation: TextAnnotation) => Range | null;
  /** Reports quotes that moved or came back without the surface's DOM changing. */
  readonly subscribe?: (moved: () => void) => () => void;
}

interface LocatedAnnotation {
  annotation: TextAnnotation;
  index: number;
  rect: DOMRect;
  bounds: DOMRect;
  /** Whole Blocks are marked as a box, since an image or a divider has no text to highlight. */
  box?: DOMRect;
  fallback?: boolean;
}

const quotesWholeBlocks = ({ source }: TextAnnotation) =>
  source.kind === "page" && source.start.offset === undefined;

/** Numbered pins, highlights and the comment editor over the content annotations quote. */
export function TextAnnotationLayer({
  root,
  controller,
  surface,
  commenting = true,
  onActivate,
  onFinish,
}: {
  root: HTMLElement;
  controller: Controller;
  surface: TextAnnotationSurface;
  /** False while another view of the same content holds the open comment. */
  commenting?: boolean;
  onActivate?: () => void;
  onFinish?: () => void;
}) {
  const intl = useIntl();
  const [locations, setLocations] = useState<readonly LocatedAnnotation[]>([]);
  const highlightId = `text-annotation-${useId().replaceAll(":", "")}`;
  const { textAnnotations: annotations, activeAnnotationId } = controller.draft;
  const hasAnnotations = annotations.some(surface.owns);
  const [previousHasAnnotations, setPreviousHasAnnotations] = useState(hasAnnotations);
  if (previousHasAnnotations !== hasAnnotations) {
    setPreviousHasAnnotations(hasAnnotations);
    if (!hasAnnotations) setLocations([]);
  }
  useEffect(() => {
    const annotation = annotations.find((entry) => entry.id === activeAnnotationId);
    if (!commenting || !annotation || !surface.owns(annotation)) return;
    const range = surface.locate(root, annotation);
    const start =
      range && (range.startContainer.childNodes[range.startOffset] ?? range.startContainer);
    const element = start instanceof Element ? start : start?.parentElement;
    if (
      !range ||
      !(element instanceof HTMLElement) ||
      readVisibleSelectionRect(
        range,
        element,
        root.querySelector('[data-thread-scroll-footer="true"]')?.getBoundingClientRect().top,
      )
    )
      return;
    element.scrollIntoView({ block: "center", behavior: "instant" });
  }, [activeAnnotationId, annotations, commenting, root, surface]);
  useEffect(() => {
    if (!annotations.some(surface.owns)) return;
    let frame: number | null = null;
    const sheet = document.createElement("style");
    sheet.textContent = `::highlight(${highlightId}) { background-color: #128dff66; }`;
    document.head.append(sheet);
    const measure = () => {
      frame = null;
      const ranges: Range[] = [];
      const footerTop = root
        .querySelector('[data-thread-scroll-footer="true"]')
        ?.getBoundingClientRect().top;
      const next = annotations.flatMap((annotation, index): LocatedAnnotation[] => {
        const range = surface.owns(annotation) ? surface.locate(root, annotation) : null;
        if (!range) return [];
        const wholeBlocks = quotesWholeBlocks(annotation);
        if (!wholeBlocks) ranges.push(range);
        const element =
          range.commonAncestorContainer instanceof HTMLElement
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement;
        if (!element) return [];
        const rect = readVisibleSelectionRect(range, element, footerTop);
        const bounds = readSelectionVisibleBounds(element, footerTop);
        if (!rect || !bounds) return [];
        const box = wholeBlocks
          ? intersectSelectionRect(range.getBoundingClientRect(), bounds)
          : null;
        return [{ annotation, index, rect, bounds, ...(box ? { box } : {}) }];
      });
      // An unloaded or changed source must not make an authored comment impossible to edit.
      const unresolved = annotations.find(
        (entry) =>
          entry.id === activeAnnotationId &&
          surface.owns(entry) &&
          !next.some(({ annotation }) => annotation.id === entry.id),
      );
      const viewport = unresolved ? readSelectionVisibleBounds(root, footerTop) : null;
      if (unresolved && viewport && viewport.width > 16) {
        next.push({
          annotation: unresolved,
          index: annotations.indexOf(unresolved),
          rect: new DOMRect(viewport.left + viewport.width / 2, viewport.bottom, 0, 0),
          bounds: viewport,
          fallback: true,
        });
      }
      if (typeof Highlight !== "undefined")
        CSS.highlights.set(highlightId, new Highlight(...ranges));
      setLocations(next);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(measure);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    const unsubscribe = surface.subscribe?.(schedule);
    schedule();
    return () => {
      unsubscribe?.();
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      globalThis.CSS?.highlights?.delete(highlightId);
      sheet.remove();
    };
  }, [annotations, activeAnnotationId, highlightId, root, surface]);

  const active = commenting
    ? locations.find(({ annotation }) => annotation.id === activeAnnotationId)
    : undefined;
  return createPortal(
    <>
      {locations.map(({ annotation, box }) =>
        box ? (
          <div
            key={annotation.id}
            aria-hidden="true"
            className={`pointer-events-none fixed rounded-md bg-[#128dff]/15 ${APP_SHELL_FLOATING_UI_LAYER_CLASS}`}
            style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
          />
        ) : null,
      )}
      {locations
        .filter((location) => !location.fallback)
        .map(({ annotation, index, rect }) => (
          <button
            key={annotation.id}
            type="button"
            aria-label={intl.formatMessage(
              {
                id: "conversation.responseTextAnnotationLayer.annotation",
                defaultMessage:
                  "{kind, select, page {Page annotation {index}} other {Response annotation {index}}}",
              },
              { kind: annotation.source.kind, index: index + 1 },
            )}
            data-text-annotation-id={annotation.id}
            className={`fixed size-[25px] origin-bottom-left rounded-[50%_50%_50%_3px] bg-background-info-solid p-0 font-sans text-[11px] font-bold text-white shadow-[0_0_0_1px_white] outline-hidden hover:scale-[1.08] focus-visible:ring-2 focus-visible:ring-ring ${APP_SHELL_FLOATING_UI_LAYER_CLASS}`}
            style={{ left: rect.right, top: rect.top - 12.5, transform: "translate(-50%, -50%)" }}
            onClick={() => {
              onActivate?.();
              controller.editAnnotation(annotation.id);
            }}
          >
            {index + 1}
          </button>
        ))}
      {active ? (
        <AnnotationCommentEditor
          key={active.annotation.id}
          location={active}
          controller={controller}
          onFinish={onFinish}
        />
      ) : null}
    </>,
    document.body,
  );
}

function AnnotationCommentEditor({
  location,
  controller,
  onFinish,
}: {
  location: LocatedAnnotation;
  controller: Controller;
  onFinish?: () => void;
}) {
  const intl = useIntl();
  const { annotation, rect, bounds } = location;
  const [height, setHeight] = useState(43);
  const ref = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const beforeDictation = useRef("");
  const blurFrame = useRef<number | null>(null);
  const finish = (direct = false) => {
    controller.finishAnnotation(direct);
    onFinish?.();
  };
  const insertTranscript = (text: string) => {
    controller.updateAnnotation(
      annotation.id,
      [beforeDictation.current, text].filter(Boolean).join(" "),
    );
    input.current?.focus();
  };
  const dictation = useComposerDictation({
    enabled: true,
    globalTarget: {
      id: `text-annotation:${annotation.id}`,
      priority: 20,
      admission: () => (input.current === document.activeElement ? null : "unavailable"),
    },
    transcript: {
      start: () => {
        beforeDictation.current = controller.draft.annotationDraft;
      },
      update: insertTranscript,
      preserve: () => {},
      cancel: () => controller.updateAnnotation(annotation.id, beforeDictation.current),
    },
    onTranscriptInsert: insertTranscript,
    onTranscriptAppend: insertTranscript,
    onTranscriptSend: (text) => {
      insertTranscript(text);
      finish(true);
    },
    onStartError: showDictationStartError,
    onTranscribeError: (error) => toast.danger(dictationErrorMessage(error)),
    onUnsupported: () =>
      toast.danger(
        getIntl().formatMessage({
          id: "conversation.responseTextAnnotationLayer.dictationUnavailable",
          defaultMessage: "Dictation is unavailable",
        }),
      ),
  });
  const onDismiss = () => {
    if (
      dictation.isDictating ||
      dictation.isStarting ||
      dictation.isTranscribing ||
      (controller.draft.annotationMode === "create" && controller.draft.annotationDraft.trim())
    ) {
      input.current?.focus();
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches)
        ref.current?.animate(
          [{ translate: "0" }, { translate: "-3px" }, { translate: "3px" }, { translate: "0" }],
          { duration: 160 },
        );
      return;
    }
    controller.editAnnotation(null);
  };
  const dismissFromOutside = useEffectEvent(onDismiss);
  useLayoutEffect(() => {
    input.current?.focus();
  }, []);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(() =>
      setHeight(ref.current?.getBoundingClientRect().height ?? 43),
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || ref.current?.contains(event.target)) return;
      if (event.target instanceof Element && event.target.closest("[data-text-annotation-id]"))
        return;
      dismissFromOutside();
    };
    window.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("pointerdown", outside);
      if (blurFrame.current !== null) cancelAnimationFrame(blurFrame.current);
    };
  }, []);
  const width = Math.min(294, bounds.width - 16);
  const left = Math.max(
    bounds.left + 8,
    Math.min(rect.left + rect.width / 2 - width / 2, bounds.right - 8 - width),
  );
  const overlapsMarker =
    !location.fallback && left < rect.right + 12.5 && left + width > rect.right - 12.5;
  const above = rect.top - (overlapsMarker ? 25 : 0) - height - 8;
  const top = above >= 8 ? above : Math.min(rect.bottom + 8, window.innerHeight - height - 8);
  return (
    <form
      ref={ref}
      aria-label={intl.formatMessage(
        {
          id: "conversation.responseTextAnnotationLayer.commentLabel",
          defaultMessage:
            "{kind, select, page {Page annotation comment} other {Response annotation comment}}",
        },
        { kind: annotation.source.kind },
      )}
      className={`fixed flex max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-[22px] border border-default bg-surface-elevated-secondary font-sans shadow-sm ${APP_SHELL_FLOATING_UI_LAYER_CLASS}`}
      style={{ left, top, width }}
      onFocusCapture={() => {
        if (blurFrame.current !== null) cancelAnimationFrame(blurFrame.current);
        blurFrame.current = null;
      }}
      onBlurCapture={() => {
        if (blurFrame.current !== null) cancelAnimationFrame(blurFrame.current);
        blurFrame.current = requestAnimationFrame(() => {
          blurFrame.current = null;
          if (!ref.current?.isConnected || !document.hasFocus()) return;
          if (ref.current.contains(document.activeElement)) return;
          onDismiss();
        });
      }}
      onSubmit={(event) => {
        event.preventDefault();
        finish();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          controller.escapeAnnotation();
        }
      }}
    >
      {controller.draft.annotationMode === "edit" ? (
        <div className="flex w-full items-start gap-2 border-b border-default px-4 py-3 text-sm">
          <p className="line-clamp-3 min-w-0 flex-1 text-tertiary">{annotation.text}</p>
          <button
            type="button"
            aria-label={intl.formatMessage({
              id: "conversation.responseTextAnnotationLayer.delete",
              defaultMessage: "Delete annotation",
            })}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-tertiary hover:bg-(--color-background-primary-ghost-hover)"
            onClick={() => controller.removeAnnotation(annotation.id)}
          >
            <DeleteIcon className="icon-xs" />
          </button>
        </div>
      ) : null}
      <div className="flex w-full items-center gap-2 py-[7px] pr-2 pl-4">
        <textarea
          ref={input}
          aria-label={intl.formatMessage({
            id: "conversation.responseTextAnnotationLayer.note",
            defaultMessage: "Note",
          })}
          rows={1}
          placeholder={intl.formatMessage({
            id: "conversation.responseTextAnnotationLayer.commentPlaceholder",
            defaultMessage: "Add an optional comment…",
          })}
          value={controller.draft.annotationDraft}
          className="max-h-40 min-h-6 min-w-0 flex-1 resize-none bg-transparent py-0 text-sm leading-6 [field-sizing:content] text-default outline-none placeholder:text-tertiary"
          onChange={(event) => {
            controller.updateAnnotation(annotation.id, event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            finish(event.metaKey || event.ctrlKey);
          }}
        />
        <button
          type="button"
          aria-label={
            dictation.isDictating
              ? intl.formatMessage({
                  id: "conversation.responseTextAnnotationLayer.stopDictation",
                  defaultMessage: "Stop dictation",
                })
              : intl.formatMessage({
                  id: "conversation.responseTextAnnotationLayer.dictate",
                  defaultMessage: "Dictate",
                })
          }
          disabled={dictation.isStarting || dictation.isTranscribing}
          className="flex size-7 shrink-0 items-center justify-center rounded-full text-default hover:bg-(--color-background-primary-ghost-hover) disabled:opacity-40"
          onClick={() =>
            dictation.isDictating
              ? dictation.stopDictation("insert")
              : void dictation.startDictation()
          }
        >
          <DictationMicrophoneIcon className="icon-xs" />
        </button>
        <button
          type="submit"
          aria-label={intl.formatMessage({
            id: "conversation.responseTextAnnotationLayer.comment",
            defaultMessage: "Comment",
          })}
          className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-solid text-primary-solid hover:opacity-80"
        >
          <CheckmarkIcon className="icon-xs" />
        </button>
      </div>
    </form>
  );
}
