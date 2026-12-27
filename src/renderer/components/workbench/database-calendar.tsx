import { useRef } from "react";
import { databasePropertyOptionDotColor } from "@/components/database/property-value-chip";
import { CalendarView } from "@/features/schedule/calendar/calendar-view";
import { propertyLabel } from "@/lib/database-labels";
import type { DatabaseViewRenderModel } from "@/lib/database-view-render-model";
import { useIntl } from "@/lib/i18n";
import { columnStyles } from "@/lib/status-presentation";
import { useWorkbenchViewContent } from "@/lib/use-workbench-view-content";
import {
  createWorkbenchViewSnapshot,
  workbenchElementInViewport,
  workbenchViewOccurrence,
  type WorkbenchViewContentBinding,
} from "@/lib/workbench-view-content";
import { toCoreDatabaseViewPreferencesOverride } from "../../../shared/core-database-view-preferences";
import {
  DEFAULT_DATABASE_VIEW_CALENDAR,
  type EffectiveDatabaseView,
} from "../../../shared/database-kernel";
import { databaseViewGesturePreferencesOverride } from "../../../shared/database-view-presentation";
import type { CalendarPage } from "../../../shared/page-schedule";
import type { DatabaseViewPageOpenHandler } from "./database-view-page-open";

/** Priority options have no color of their own, and their text colors are too dark to fill a block. */
const PRIORITY_COLORS: Readonly<Record<string, string>> = {
  "p0-critical": "red",
  "p1-high": "orange",
  "p2-medium": "yellow",
  "p3-low": "gray",
};

const colorBy =
  (propertyId: string | null | undefined) =>
  ({ color }: CalendarPage): string | null => {
    if (!color) return null;
    const status = propertyId === "status" ? columnStyles[color.option_id]?.accentColor : null;
    return (
      status ??
      databasePropertyOptionDotColor(
        color.color ?? PRIORITY_COLORS[color.option_id],
        color.option_id,
      )
    );
  };

/** A Database View laid out by time. It reads its own period, so nothing on screen is a page of rows. */
export function DatabaseCalendar({
  model,
  effectivePresentation,
  searchQuery,
  onOpenPage,
  workbenchContent,
}: {
  readonly model: DatabaseViewRenderModel;
  readonly effectivePresentation: EffectiveDatabaseView;
  readonly searchQuery: string;
  readonly onOpenPage: DatabaseViewPageOpenHandler;
  readonly workbenchContent?: WorkbenchViewContentBinding;
}) {
  const intl = useIntl();
  const rootRef = useRef<HTMLDivElement>(null);
  const calendar = effectivePresentation.presentation.calendar ?? DEFAULT_DATABASE_VIEW_CALENDAR;
  const { placeBy } = calendar;
  const property =
    placeBy === DEFAULT_DATABASE_VIEW_CALENDAR.placeBy
      ? undefined
      : model.query.properties.find(({ propertyId }) => propertyId === placeBy);
  const dateName = property && propertyLabel(property, intl);
  const search = searchQuery.trim().toLowerCase();

  useWorkbenchViewContent(workbenchContent, (request) => {
    if (!workbenchContent || !rootRef.current?.isConnected) return null;
    const rows = new Map(model.query.rows.map((row) => [row.page.pageId, row]));
    const elements = [
      ...rootRef.current.querySelectorAll<HTMLElement>(
        "[data-calendar-grid] [data-calendar-item][data-database-view-page-id]",
      ),
    ];
    const occurrences = elements.flatMap((element) => {
      const row = rows.get(element.dataset.databaseViewPageId!);
      return row
        ? [
            workbenchViewOccurrence({
              row,
              displayKey: element.dataset.calendarItem!,
              occurrenceKey: null,
              groupPath: [],
              ancestorPageIds: [],
              mounted: true,
              inViewport: workbenchElementInViewport(element),
              selected: false,
            }),
          ]
        : [];
    });
    return createWorkbenchViewSnapshot({
      request,
      binding: workbenchContent,
      model,
      effective: effectivePresentation,
      search: { current: searchQuery, deferred: searchQuery },
      pending: { options: false, optimistic: false, loading: false },
      selection: {
        allMatching: false,
        selectedOccurrenceKeys: [],
        excludedOccurrenceKeys: [],
        anchorOccurrenceKey: null,
        activeOccurrenceKey: null,
      },
      collapsedOccurrenceKeys: [],
      occurrences,
      // A calendar shows a period, so its rows are never all the View has.
      totalOccurrenceCount: null,
      allRowsLoaded: false,
      viewportKnown: true,
    });
  });

  return (
    <div ref={rootRef} className="flex h-full min-h-0">
      <CalendarView
        surfaceKey={`view:${model.databaseViewId}`}
        scope={{
          kind: "view",
          view_id: model.databaseViewId,
          preferences_override: toCoreDatabaseViewPreferencesOverride(
            databaseViewGesturePreferencesOverride(effectivePresentation),
          ),
        }}
        historyScope={model}
        placeBy={dateName ? { propertyId: placeBy, name: dateName } : null}
        trayTitle={
          dateName
            ? intl.formatMessage(
                { id: "database.calendar.withoutDate", defaultMessage: "No {property}" },
                { property: dateName },
              )
            : intl.formatMessage({
                id: "schedule.calendar.trayTitle",
                defaultMessage: "To schedule",
              })
        }
        colorOf={colorBy(calendar.colorBy)}
        shows={(page) =>
          !search ||
          page.title.toLowerCase().includes(search) ||
          (page.page_key?.toLowerCase().includes(search) ?? false)
        }
        destinations={[
          {
            id: model.dataSourceId,
            name: model.databaseName,
            databaseId: model.databaseId,
            dataSourceId: model.dataSourceId,
            viewId: model.databaseViewId,
          },
        ]}
        onOpenPage={(pageId, title) => onOpenPage(pageId, title, "preview")}
      />
    </div>
  );
}
