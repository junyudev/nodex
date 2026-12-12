import { useState, type ComponentProps } from "react";
import { InboxTriage } from "./inbox-triage";
import type { InboxRowEdit } from "./inbox-presentation";

/** A row as the Inbox holds it: what the reader changes on its suggestion stays until decided. */
export function InboxTriageWithRowEdits(
  props: Omit<ComponentProps<typeof InboxTriage>, "rowEdit" | "onRowEditChange">,
) {
  const [rowEdit, setRowEdit] = useState<InboxRowEdit | null>(null);
  return <InboxTriage {...props} rowEdit={rowEdit} onRowEditChange={setRowEdit} />;
}
