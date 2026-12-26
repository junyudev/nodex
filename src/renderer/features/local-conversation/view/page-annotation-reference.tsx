import { NodexReference } from "@/components/nodex-reference/nodex-reference";
import type { PageAnnotationSource } from "../../../../shared/thread-text-selection";

/** Names the Page an annotation quotes, and opens it at the first Block quoted. */
export function PageAnnotationReference({ source }: { readonly source: PageAnnotationSource }) {
  return (
    <NodexReference
      variant="mention"
      destination={{ kind: "page", pageId: source.pageId, blockId: source.start.blockId }}
      titleSnapshot={source.titleSnapshot}
    />
  );
}
