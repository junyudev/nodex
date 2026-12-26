import type { RefObject } from "react";
import type * as Y from "yjs";
import { CollaborativePageTitle } from "@/components/block-documents/collaborative-page-title";
import type { ContentInteractionHistoryScope } from "@/lib/content-interaction-history";
import type { NfmEditorBoundaryHandle } from "./editor/nfm-editor";

function isCaretAtEnd(root: HTMLElement): boolean {
  const selection = root.ownerDocument.getSelection();
  if (!selection?.isCollapsed || selection.rangeCount === 0) return false;
  const rest = root.ownerDocument.createRange();
  rest.selectNodeContents(root);
  const caret = selection.getRangeAt(0);
  rest.setStart(caret.endContainer, caret.endOffset);
  return rest.toString().length === 0;
}

/** The live title of a Page whose body follows it: the caret moves from one into the other. */
export function PageDocumentTitle({
  title,
  pageId,
  historyScope,
  onValueChange,
  autoFocus,
  bodyNavigationRef,
  titleRef,
  className,
}: {
  readonly titleRef: RefObject<HTMLDivElement | null>;
  readonly className?: string;
  readonly title: Y.Text;
  readonly pageId: string;
  readonly historyScope: ContentInteractionHistoryScope;
  readonly onValueChange?: (title: string) => void;
  readonly autoFocus?: boolean;
  readonly bodyNavigationRef: RefObject<NfmEditorBoundaryHandle | null>;
}) {
  return (
    <CollaborativePageTitle
      ref={titleRef}
      className={className}
      pageId={pageId}
      title={title}
      historyScope={historyScope}
      autoFocus={autoFocus}
      onValueChange={onValueChange}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
        // The title is one line: Enter continues into the body, as does ↓ from its end.
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          bodyNavigationRef.current?.openLineAtStart();
          return;
        }
        if (event.key === "ArrowDown" && !event.shiftKey && isCaretAtEnd(event.currentTarget)) {
          if (bodyNavigationRef.current?.focusBoundary("down")) event.preventDefault();
        }
      }}
    />
  );
}
