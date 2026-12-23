import { useIntl } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { BackIcon } from "@/components/shared/icons";
import { Link16Glyph } from "@/components/shared/icons/outline-glyphs";
import { CheckmarkMdIcon } from "@/components/shared/icons/plugin-detail-icons";
import { ViewerControlGroup, ViewerHeader, ViewerIconButton } from "@/components/ui/viewer-header";
import { PageAutomationsControl } from "@/features/automations/page-automations-control";
import type { PageAutomationTarget } from "@/features/automations/page-automations";
import type { NfmEditorCommands } from "../editor/nfm-editor-commands";
import { PageStageBreadcrumb, type PageStageLocationProps } from "./breadcrumb";
import { PageStageInsertTools } from "./insert-tools";
import { PageStageMenu, type PageStageMenuActions } from "./page-menu";

const COPIED_FEEDBACK_MS = 2000;

interface PageStageToolbarProps {
  readonly saving: boolean;
  /** The Page is still opening: controls are inert but keep their resting appearance. */
  readonly pending?: boolean;
  /** Absent while the Page opens. */
  readonly menu: PageStageMenuActions | null;
  /** Absent while the body editor is not showing. */
  readonly editorCommands: NfmEditorCommands | null;
  /** What an automation made here is for. Absent where the Page has no way to Automations. */
  readonly automations?: PageAutomationTarget | null;
  /** Copies the Page's link, resolving whether it reached the clipboard. Absent while it opens. */
  readonly onCopyLink?: (() => Promise<boolean>) | null;
  /** Where the Page lives, read from its ownership. */
  readonly location?: PageStageLocationProps;
  readonly onNavigateBack?: () => void;
}

function CopyLinkButton({ onCopy }: { readonly onCopy: () => Promise<boolean> }) {
  const intl = useIntl();

  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => window.clearTimeout(timeout);
  }, [copied]);
  return (
    <ViewerIconButton
      label={
        copied
          ? intl.formatMessage({ id: "board.toolbar.copied", defaultMessage: "Copied" })
          : intl.formatMessage({ id: "board.toolbar.copyLink", defaultMessage: "Copy link" })
      }
      data-tab-preview-pin-exempt="true"
      onClick={() => {
        void onCopy().then(setCopied);
      }}
    >
      {copied ? <CheckmarkMdIcon /> : <Link16Glyph />}
    </ViewerIconButton>
  );
}

/**
 * The Page's floating header. It keeps only what is used while writing or has something to show:
 * the Page itself (where it lives and its menu) and the tools that write into its body lead, its
 * automations and link trail, and everything else is in the menu. A Page that is still opening
 * renders the same leading controls.
 */
export function PageStageToolbar({
  saving,
  pending = false,
  menu,
  editorCommands,
  automations,
  onCopyLink,
  location,
  onNavigateBack,
}: PageStageToolbarProps) {
  const intl = useIntl();
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const automationsButtonRef = useRef<HTMLButtonElement | null>(null);

  return (
    <ViewerHeader
      className="@container/page-toolbar w-full"
      density="compact"
      placement="overlay"
      label={intl.formatMessage({ id: "board.toolbar.page", defaultMessage: "Page" })}
      leading={[
        {
          id: "page",
          allowShrink: location !== undefined,
          content: (
            <>
              {onNavigateBack ? (
                <ViewerIconButton
                  label={intl.formatMessage({
                    id: "board.toolbar.backToLibrary",
                    defaultMessage: "Back to Library",
                  })}
                  onClick={onNavigateBack}
                >
                  <BackIcon className="icon-xs" />
                </ViewerIconButton>
              ) : null}
              <ViewerControlGroup
                shrink
                label={intl.formatMessage({
                  id: "board.toolbar.locationAndActions",
                  defaultMessage: "Page location and actions",
                })}
              >
                {location ? <PageStageBreadcrumb {...location} /> : null}
                <PageStageMenu
                  actions={menu}
                  pending={pending}
                  onOpenAutomations={
                    automations
                      ? () => {
                          setAutomationsOpen(true);
                          return automationsButtonRef.current;
                        }
                      : undefined
                  }
                />
              </ViewerControlGroup>
            </>
          ),
        },
        {
          id: "editing",
          collapsePriority: 0,
          content: <PageStageInsertTools commands={editorCommands} pending={pending} />,
        },
        {
          id: "saving",
          hidePriority: 0,
          content: saving ? (
            <span className="px-1 text-xs text-token-description-foreground" role="status">
              {intl.formatMessage({ id: "board.toolbar.saving", defaultMessage: "Saving…" })}
            </span>
          ) : null,
        },
      ]}
      trailing={[
        {
          id: "beside",
          content:
            automations || onCopyLink ? (
              <ViewerControlGroup
                label={intl.formatMessage({
                  id: "board.toolbar.automationsAndLink",
                  defaultMessage: "Page automations and link",
                })}
              >
                {automations ? (
                  <PageAutomationsControl
                    page={automations}
                    open={automationsOpen}
                    onOpenChange={setAutomationsOpen}
                    buttonRef={automationsButtonRef}
                    disabled={pending}
                  />
                ) : null}
                {onCopyLink ? <CopyLinkButton onCopy={onCopyLink} /> : null}
              </ViewerControlGroup>
            ) : null,
        },
      ]}
    />
  );
}
