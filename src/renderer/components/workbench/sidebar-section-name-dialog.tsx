import { FormattedMessage, useIntl, getIntl, type MessageDescriptor } from "@/lib/i18n";
import { useState } from "react";

import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogForm,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { toastFailure } from "@/lib/failure-toast";

export interface SidebarSectionNameDialogProps {
  readonly initialValue?: string;
  readonly title: string | MessageDescriptor;
  readonly description: string | MessageDescriptor;
  readonly onClose: () => void;
  /** Applies the name; a rejection is reported after the dialog has closed. */
  readonly onSave: (name: string) => Promise<unknown>;
  readonly allowEmpty?: boolean;
}

export function SidebarSectionNameDialog({
  initialValue = "",
  title,
  description,
  onClose,
  onSave,
  allowEmpty = false,
}: SidebarSectionNameDialogProps) {
  const intl = useIntl();
  const [name, setName] = useState(initialValue);
  const normalized = name.trim();

  return (
    <NodexDialog open onOpenChange={(open) => !open && onClose()}>
      <NodexDialogContent size="narrow">
        <NodexDialogForm
          onSubmit={(event) => {
            event.preventDefault();
            if (!normalized && !allowEmpty) return;
            // The sidebar shows the Section at once, so nothing here waits to see it land.
            onSave(normalized || "New section").catch((error: unknown) =>
              toastFailure(
                getIntl().formatMessage({
                  id: "workbench.sidebarSectionNameDialog.saveFailed",
                  defaultMessage: "Couldn’t save section",
                }),
                error,
              ),
            );
            onClose();
          }}
        >
          <NodexDialogHeader>
            <NodexDialogTitle>
              {typeof title === "string" ? title : intl.formatMessage(title)}
            </NodexDialogTitle>
            <NodexDialogDescription>
              {typeof description === "string" ? description : intl.formatMessage(description)}
            </NodexDialogDescription>
          </NodexDialogHeader>
          <NodexDialogBody>
            <input
              autoFocus
              aria-label={intl.formatMessage({
                id: "workbench.sidebarSectionNameDialog.name",
                defaultMessage: "Section name",
              })}
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              className="w-full rounded-xl border border-token-border bg-token-main-surface-primary px-3 py-2 text-base text-token-input-foreground shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-token-focus-border"
              placeholder={intl.formatMessage({
                id: "workbench.sidebarSectionNameDialog.name",
                defaultMessage: "Section name",
              })}
            />
          </NodexDialogBody>
          <NodexDialogFooter>
            <NodexDialogAction onClick={onClose}>
              <FormattedMessage
                id="workbench.sidebarSectionNameDialog.cancel"
                defaultMessage="Cancel"
              />
            </NodexDialogAction>
            <NodexDialogAction tone="primary" type="submit" disabled={!normalized && !allowEmpty}>
              {intl.formatMessage({
                id: "workbench.sidebarSectionNameDialog.save",
                defaultMessage: "Save",
              })}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogForm>
      </NodexDialogContent>
    </NodexDialog>
  );
}
