import {
  stableStringifyDatabaseJson,
  type EffectiveDatabaseView,
} from "../../shared/database-kernel";
import { cn } from "./utils";

export interface ArrangedDatabaseView {
  /** The settings to draw with: the chosen ones, over the arrangement the rows really have. */
  readonly effective: EffectiveDatabaseView;
  /** Whether Core is still arranging the rows for the chosen settings. */
  readonly arranging: boolean;
}

/** The settings Core applies to rows: which ones there are, their groups and their order. */
const arrangementOf = ({ rules, presentation }: EffectiveDatabaseView) => ({
  rules,
  group: presentation.group,
  subgroup: presentation.subgroup,
  groupDirection: presentation.groupDirection,
  completion: presentation.completion,
  hierarchy: presentation.hierarchy,
});

const arrangementKey = (view: EffectiveDatabaseView): string =>
  stableStringifyDatabaseJson(arrangementOf(view));

/**
 * How to draw rows that were read for `rows` once a person has chosen `chosen`.
 *
 * Shown Properties, colors and other looks apply at once. Filters, sorting and
 * grouping wait for Core, because only Core sees every Page: until its rows
 * arrive, the ones on screen keep the groups and order they were read with
 * instead of appearing under headings they do not belong to.
 */
export const arrangeDatabaseView = (
  chosen: EffectiveDatabaseView,
  rows: EffectiveDatabaseView | null | undefined,
): ArrangedDatabaseView => {
  if (!rows || arrangementKey(rows) === arrangementKey(chosen))
    return { effective: chosen, arranging: false };
  const { rules, ...arrangement } = arrangementOf(rows);
  const { showEmptyGroups } = rows.presentation.display;
  return {
    effective: {
      ...chosen,
      rules,
      presentation: {
        ...chosen.presentation,
        ...arrangement,
        // The rows' own groups keep their empty ones, which the chosen groups may not have.
        display: { ...chosen.presentation.display, showEmptyGroups },
      },
    },
    arranging: true,
  };
};

/** Fades rows that Core is still arranging, but only once that takes long enough to notice. */
export const databaseViewRowsClassName = (arranging: boolean): string =>
  cn("transition-opacity duration-150", arranging && "opacity-60 delay-150");
