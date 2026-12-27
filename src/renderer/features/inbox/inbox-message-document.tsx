import { useState, type ReactNode } from "react";
import type { InboxItem } from "../../../shared/inbox";
import { readMarkdown } from "../../../shared/nodex-markdown";
import { MessageDocument } from "@/components/message/message-document";
import { useLibraryMetadata } from "@/lib/use-library-navigation";
import { isSentInboxItem } from "./inbox-intents";
import { inboxPageRoutingContext } from "./inbox-presentation";

/**
 * A message as its Page holds it now, with the Page's own access to the Files it shows. One just
 * sent has no Page to read through yet, so it reads them as its composer did, and goes on doing so
 * while it shows: changing over once the Page exists would load its images again. `lead` opens its
 * first line. A message someone else sent reads as a `brief`, receding beneath its headline when it
 * has one.
 */
export function InboxMessageDocument({
  item,
  lead,
  brief = false,
  recede = false,
}: {
  readonly item: InboxItem;
  readonly lead?: ReactNode;
  readonly brief?: boolean;
  readonly recede?: boolean;
}) {
  const library = useLibraryMetadata();
  const [shownFromSend] = useState(() => isSentInboxItem(item));
  return (
    <MessageDocument
      blocks={readMarkdown(item.body)}
      contentKey={item.body}
      lead={lead}
      brief={brief}
      recede={recede}
      fileAuthority={
        library.data
          ? {
              contentRoutingContext: inboxPageRoutingContext(item),
              storeEpoch: library.data.storeEpoch,
              libraryId: library.data.libraryId,
              readSource: shownFromSend
                ? { kind: "direct" }
                : { kind: "page", page_id: item.pageId },
            }
          : null
      }
    />
  );
}
