import { getIntl } from "@/lib/i18n";
import { lazy } from "react";
import { toast } from "@/components/ui/toast";
import type { ScopeHandle } from "./maitai";
import { isModalOpen, openModal } from "./modal-registry";
import type { PageCreateDraftSnapshot } from "./page-create-draft";
import type { PageCreateOrigin } from "./page-create-focus";
import { getPageCreateTarget, type PageCreateTarget } from "./page-create-target-registry";

const PageCreateDialog = lazy(async () => ({
  default: (await import("@/components/board/page-create-dialog")).PageCreateDialog,
}));

export interface PageCreateRequest {
  readonly target: PageCreateTarget;
  readonly origin: PageCreateOrigin;
  readonly snapshot?: PageCreateDraftSnapshot;
}

export interface PageCreateDraftRestoreRequest extends PageCreateRequest {
  readonly snapshot: PageCreateDraftSnapshot;
}

function focusOpenPageCreateDialog(): void {
  if (typeof document === "undefined") return;
  requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>(
        "[data-page-create-dialog] input, [data-page-create-dialog] [contenteditable='true']",
      )
      ?.focus();
  });
}

export function requestPageCreate(appHandle: ScopeHandle, request: PageCreateRequest): boolean {
  if (isModalOpen(appHandle, PageCreateDialog)) {
    focusOpenPageCreateDialog();
    return true;
  }

  openModal(appHandle, PageCreateDialog, {
    requestId: crypto.randomUUID(),
    target: request.target,
    origin: request.origin,
    restoredSnapshot: request.snapshot,
  });
  return true;
}

const CLOSED_DRAFT_NOTICE_MS = 10_000;

/**
 * Keeps a draft within reach after its dialog closed. The notice stays until
 * the draft is open again, so choosing Restore too early never loses it.
 */
export function offerPageCreateDraft(
  appHandle: ScopeHandle,
  request: PageCreateDraftRestoreRequest,
  notice:
    | { readonly kind: "closed" }
    | { readonly kind: "create_failed"; readonly message: string },
): void {
  const action = {
    label: getIntl().formatMessage({
      id: "lib.pageCreateWorkflow.restore",
      defaultMessage: "Restore",
    }),
    onClick: () => restorePageCreateDraft(appHandle, request),
  };
  if (notice.kind === "create_failed") {
    toast.danger(notice.message, { duration: 0, action });
    return;
  }
  toast.info(
    getIntl().formatMessage({
      id: "lib.pageCreateWorkflow.draftClosed",
      defaultMessage: "Page draft closed",
    }),
    {
      id: `page-create-draft:${request.target.surfaceId}`,
      duration: CLOSED_DRAFT_NOTICE_MS,
      action,
    },
  );
}

function restorePageCreateDraft(
  appHandle: ScopeHandle,
  request: PageCreateDraftRestoreRequest,
): boolean {
  const unavailable = (message: string): false => {
    toast.info(message, { id: "page-create-restore-unavailable" });
    return false;
  };
  if (isModalOpen(appHandle, PageCreateDialog))
    return unavailable(
      getIntl().formatMessage({
        id: "lib.pageCreateWorkflow.draftOpen",
        defaultMessage: "Close the open Page draft to restore this one.",
      }),
    );
  const mountedTarget = getPageCreateTarget(appHandle, request.target.surfaceId);
  if (!mountedTarget)
    return unavailable(
      getIntl().formatMessage({
        id: "lib.pageCreateWorkflow.restoreDraft",
        defaultMessage: "Return to the original Board to restore this Page draft.",
      }),
    );

  return requestPageCreate(appHandle, {
    target: mountedTarget,
    origin: request.origin,
    snapshot: request.snapshot,
  });
}
