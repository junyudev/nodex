import { useId, useRef, type ReactNode, type RefObject } from "react";
import {
  BlockDocumentSurface,
  type BlockDocumentSurfaceValue,
} from "@/components/block-documents/block-document-surface";
import { PAGE_TITLE_TEXT_CLASS_NAME } from "@/components/block-documents/page-title-typography";
import {
  DATABASE_PROPERTY_CHIP_THEME_CLASS_NAME,
  DATABASE_PROPERTY_VALUE_CHIP_CLASS_NAME,
} from "@/components/database/property-value-chip";
import { NodexButton } from "@/components/ui/button";
import { useIntl } from "@/lib/i18n";
import type { PageStagePageModel } from "@/lib/page-stage-page";
import { usePageStageResource } from "@/lib/use-page-stage-resource";
import { cn } from "@/lib/utils";
import { NfmEditor, type NfmEditorBoundaryHandle } from "./editor/nfm-editor";
import { PageDocumentTitle } from "./page-document-title";
import { PageAssigneePicker } from "./page-stage/assignee-row";
import { PageStageDataSourcePropertyControl } from "./page-stage/data-source-property-control";
import { PageStageBodyPlaceholder } from "./page-stage/frame";
import { savePageMetadata } from "./page-stage/save-page-metadata";
import { usePageStageProperties } from "./page-stage/use-page-stage-properties";
import { pageDescriptionPlaceholderMessage } from "./presentation-messages";

export interface PageCardProps {
  readonly pageId: string;
  /** What the Page is called until its Document is open. */
  readonly title: string;
  /** Properties that the place showing the card says itself. */
  readonly hides?: (propertyId: string) => boolean;
  /** The title, for a host that hands the keys to the card. */
  readonly titleRef: RefObject<HTMLDivElement | null>;
  readonly onOpenPage: (pageId: string, title: string) => void;
}

/** Above the largest heading a card is likely to hold, and below the Page's own title. */
const TITLE_CLASS_NAME = "text-lg/6.5";
const nothingToSave = () => () => undefined;

/**
 * A Page in the room of a card: its title, the properties that say something, and its body. All
 * of it is the Page itself, edited in place like anywhere else it opens.
 */
export function PageCard({ pageId, title, hides, titleRef, onOpenPage }: PageCardProps) {
  const intl = useIntl();
  const clientSessionId = useId();
  const resource = usePageStageResource(pageId, { clientSessionId });
  const { detail, document, descriptor, page } = resource;
  const failure = detail.error ?? document.error;
  const layout = (parts: { readonly title: ReactNode; readonly body: ReactNode }) => (
    <div
      data-page-card={pageId}
      className="scrollbar-token flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 pb-2 [--text-document:0.875rem]"
    >
      {parts.title}
      {page ? (
        <PageCardProperties page={page} resource={resource} hides={hides} onOpenPage={onOpenPage} />
      ) : null}
      <div className="flex min-h-20 flex-1 flex-col pt-1.5">{parts.body}</div>
    </div>
  );
  const pending = layout({
    title: (
      <div aria-hidden="true" className={cn(PAGE_TITLE_TEXT_CLASS_NAME, TITLE_CLASS_NAME)}>
        {title}
      </div>
    ),
    body: failure ? (
      <div role="alert" className="flex items-center gap-2 py-1 text-sm text-token-text-secondary">
        {intl.formatMessage({
          id: "workbench.workbenchLibraryPageSurface.openFailed",
          defaultMessage: "Could not open Page",
        })}
        <NodexButton
          size="xs"
          variant="secondary"
          onClick={() => void Promise.all([detail.refetch(), document.refetch()])}
        >
          {intl.formatMessage({
            id: "workbench.workbenchLibraryPageSurface.retry",
            defaultMessage: "Retry",
          })}
        </NodexButton>
      </div>
    ) : (
      <PageStageBodyPlaceholder seed={pageId} />
    ),
  });
  if (!descriptor || failure) return pending;
  return (
    <BlockDocumentSurface
      descriptor={descriptor}
      pageTitleIdentity={{ libraryId: descriptor.libraryId, pageId }}
      isActive
      onReload={resource.reloadDocument}
      pendingFallback={pending}
      localAwarenessState={{ user: { name: "You", color: "#3b82f6" } }}
    >
      {(surface) => (
        <PageCardDocument
          pageId={pageId}
          surface={surface}
          titleRef={titleRef}
          onOpenPage={onOpenPage}
          layout={layout}
        />
      )}
    </BlockDocumentSurface>
  );
}

function PageCardDocument({
  pageId,
  surface,
  titleRef,
  onOpenPage,
  layout,
}: {
  readonly pageId: string;
  readonly surface: BlockDocumentSurfaceValue;
  readonly titleRef: RefObject<HTMLDivElement | null>;
  readonly onOpenPage: PageCardProps["onOpenPage"];
  readonly layout: (parts: { readonly title: ReactNode; readonly body: ReactNode }) => ReactNode;
}) {
  const intl = useIntl();
  const bodyNavigationRef = useRef<NfmEditorBoundaryHandle | null>(null);
  return layout({
    title: (
      <PageDocumentTitle
        titleRef={titleRef}
        className={TITLE_CLASS_NAME}
        title={surface.title}
        pageId={pageId}
        historyScope={surface.descriptor}
        bodyNavigationRef={bodyNavigationRef}
      />
    ),
    body: (
      <NfmEditor
        className="min-h-0! flex-1 [&_.bn-side-menu]:hidden"
        contentRoutingContext={surface.descriptor.routingContext}
        source={{
          kind: "collaborative-document",
          documentId: surface.documentId,
          storeEpoch: surface.descriptor.storeEpoch,
          generation: surface.descriptor.generation,
          clientSessionId: surface.clientSessionId,
          fragment: surface.body,
          user: { name: "You", color: "#3b82f6" },
          provider: { awareness: surface.awareness },
        }}
        sourcePageContext={{ pageId }}
        surfaceMutationBarrier={surface.runtime}
        placeholder={intl.formatMessage(pageDescriptionPlaceholderMessage)}
        navigationRef={bodyNavigationRef}
        onOpenPage={(target) => onOpenPage(target.pageId, target.titleSnapshot ?? "")}
      />
    ),
  });
}

/** The properties with something to say, as chips. An empty one waits on the Page itself. */
function PageCardProperties({
  page,
  resource,
  hides,
  onOpenPage,
}: {
  readonly page: PageStagePageModel;
  readonly resource: ReturnType<typeof usePageStageResource>;
  readonly hides: PageCardProps["hides"];
  readonly onOpenPage: PageCardProps["onOpenPage"];
}) {
  const intl = useIntl();
  const controls = usePageStageProperties({
    pageModel: page,
    contentRoutingContext: resource.descriptor?.routingContext ?? { kind: "library" },
    onUpdateProperty: resource.updateProperty,
    onOpenPage: ({ pageId, titleSnapshot }) => onOpenPage(pageId, titleSnapshot ?? ""),
    onRefreshProperties: resource.refreshProperties,
    beginSaving: nothingToSave,
  });
  const { pageWork } = page.page;
  const rows = controls.rows.filter((row) => row.shownByLayout && !row.empty && !hides?.(row.key));
  if (rows.length === 0 && !pageWork?.assignee) return null;
  return (
    <div
      role="group"
      aria-label={intl.formatMessage({
        id: "board.propertiesSection.properties",
        defaultMessage: "Properties",
      })}
      className={cn(
        "flex flex-wrap items-center gap-1 pt-1.5",
        "[--database-property-chip-surface:transparent]",
        DATABASE_PROPERTY_CHIP_THEME_CLASS_NAME,
      )}
    >
      {rows.map((row) => (
        <PageStageDataSourcePropertyControl
          key={row.key}
          item={row.item}
          controls={controls}
          presentation="board"
          className="max-w-full"
        />
      ))}
      {pageWork?.assignee ? (
        <PageAssigneePicker
          pageWork={pageWork}
          className={DATABASE_PROPERTY_VALUE_CHIP_CLASS_NAME}
          onChange={(next) =>
            void savePageMetadata(() => resource.updateMetadata(page.page.id, { pageWork: next }))
          }
        />
      ) : null}
    </div>
  );
}
