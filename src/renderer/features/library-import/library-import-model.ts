import { defineMessages, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import type {
  LibraryImportContainerMode,
  LibraryImportNoticeCode,
  LibraryImportOptions,
  LibraryImportOutlineNode,
  LibraryImportSourceKind,
  LibraryImportSummary,
} from "../../../shared/library-import";

/**
 * The person's review choices, kept as overrides of the outline's defaults so an unchanged
 * container always follows what the source suggested.
 */
export interface LibraryImportChoices {
  readonly modes: ReadonlyMap<string, LibraryImportContainerMode>;
  readonly included: ReadonlyMap<string, boolean>;
}

export const NO_LIBRARY_IMPORT_CHOICES: LibraryImportChoices = {
  modes: new Map(),
  included: new Map(),
};

export const isRootNode = (node: LibraryImportOutlineNode): boolean => node.kind === "root";

export const nodeIncluded = (
  node: LibraryImportOutlineNode,
  choices: LibraryImportChoices,
): boolean => isRootNode(node) || (choices.included.get(node.key) ?? !node.skippedByDefault);

export const nodeMode = (
  node: LibraryImportOutlineNode,
  choices: LibraryImportChoices,
): LibraryImportContainerMode =>
  node.database ? (choices.modes.get(node.key) ?? node.mode) : "pages";

export const withMode = (
  choices: LibraryImportChoices,
  node: LibraryImportOutlineNode,
  mode: LibraryImportContainerMode,
): LibraryImportChoices => {
  const modes = new Map(choices.modes);
  if (mode === node.mode) modes.delete(node.key);
  else modes.set(node.key, mode);
  return { ...choices, modes };
};

export const withIncluded = (
  choices: LibraryImportChoices,
  node: LibraryImportOutlineNode,
  included: boolean,
): LibraryImportChoices => {
  const next = new Map(choices.included);
  if (included === !node.skippedByDefault) next.delete(node.key);
  else next.set(node.key, included);
  return { ...choices, included: next };
};

/** The choices as Core reads them: every container left out, and modes that differ. */
export function libraryImportOptions(
  root: LibraryImportOutlineNode,
  choices: LibraryImportChoices,
): LibraryImportOptions {
  const modes: Record<string, LibraryImportContainerMode> = {};
  const skipped: string[] = [];
  const visit = (node: LibraryImportOutlineNode) => {
    if (!nodeIncluded(node, choices)) {
      skipped.push(node.key);
      return;
    }
    const mode = nodeMode(node, choices);
    if (mode !== node.mode) modes[node.key] = mode;
    node.children.forEach(visit);
  };
  visit(root);
  return { modes, skipped };
}

export interface LibraryImportSelectionTotals {
  readonly pages: number;
  readonly databases: number;
  readonly files: number;
}

/**
 * What the import will create with these choices. A container in Database mode holds
 * its notes as rows. A folder can keep its Page, and the root always does.
 */
export function libraryImportSelectionTotals(
  root: LibraryImportOutlineNode,
  choices: LibraryImportChoices,
): LibraryImportSelectionTotals {
  let pages = 0;
  let databases = 0;
  let files = 0;
  const visit = (node: LibraryImportOutlineNode) => {
    if (!nodeIncluded(node, choices)) return;
    pages += node.pages;
    files += node.files;
    if (nodeMode(node, choices) === "database") {
      databases += 1;
      if (isRootNode(node) || node.database?.keepsFolderPage) pages += 1;
    } else pages += 1;
    node.children.forEach(visit);
  };
  visit(root);
  return { pages, databases, files };
}

export interface LibraryImportReviewRow {
  readonly node: LibraryImportOutlineNode;
  readonly depth: number;
  readonly expandable: boolean;
  readonly expanded: boolean;
  /** Whether the container is part of the import, given its ancestors. */
  readonly included: boolean;
  /** Whether an ancestor left out makes this row's own choice irrelevant. */
  readonly inheritedSkip: boolean;
  readonly mode: LibraryImportContainerMode;
}

/** The visible review rows: the root, then each expanded container's children in order. */
export function libraryImportReviewRows(
  root: LibraryImportOutlineNode,
  expanded: ReadonlySet<string>,
  choices: LibraryImportChoices,
): readonly LibraryImportReviewRow[] {
  const rows: LibraryImportReviewRow[] = [];
  const visit = (node: LibraryImportOutlineNode, depth: number, ancestorIncluded: boolean) => {
    const own = nodeIncluded(node, choices);
    const included = ancestorIncluded && own;
    const isExpanded = isRootNode(node) || expanded.has(node.key);
    rows.push({
      node,
      depth,
      expandable: node.children.length > 0 && !isRootNode(node),
      expanded: isExpanded,
      included,
      inheritedSkip: !ancestorIncluded,
      mode: nodeMode(node, choices),
    });
    if (isExpanded) node.children.forEach((child) => visit(child, depth + 1, included));
  };
  visit(root, 0, true);
  return rows;
}

const INITIAL_VISIBLE_ROWS = 12;

/**
 * Containers shown open when review starts: whole levels are opened, shallowest first, while
 * the review still fits about a dozen rows, so a vault with one top folder opens onto its
 * contents and a large one starts compact.
 */
export function initiallyExpanded(root: LibraryImportOutlineNode): ReadonlySet<string> {
  const expanded = new Set<string>();
  let visible = 1 + root.children.length;
  let level = root.children;
  while (level.length > 0) {
    const next = level.flatMap((node) => node.children);
    if (next.length === 0 || visible + next.length > INITIAL_VISIBLE_ROWS) break;
    for (const node of level) if (node.children.length > 0) expanded.add(node.key);
    visible += next.length;
    level = next;
  }
  return expanded;
}

export const libraryImportProgressFraction = (summary: LibraryImportSummary): number => {
  const { total, done, failed } = summary.progress;
  if (summary.state === "planning" || total <= 0) return 0;
  return Math.min(1, (done + failed) / total);
};

export function formatLibraryImportBytes(bytes: number, intl: IntlShape): string {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return intl.formatNumber(value, {
    style: "unit",
    unit: units[unit],
    // "997 bytes" reads better than "997 byte"; larger units read best short ("1.3 MB").
    unitDisplay: unit === 0 ? "long" : "short",
    maximumFractionDigits: unit === 0 || value >= 100 ? 0 : 1,
  });
}

const SOURCE_MESSAGES = defineMessages({
  obsidian: { id: "libraryImport.source.obsidian", defaultMessage: "Obsidian" },
  notion: { id: "libraryImport.source.notion", defaultMessage: "Notion" },
  evernote: { id: "libraryImport.source.evernote", defaultMessage: "Evernote" },
  markdown: { id: "libraryImport.source.markdown", defaultMessage: "Markdown" },
});

const SOURCE_DESCRIPTIONS = defineMessages({
  obsidian: { id: "libraryImport.sourceDescription.obsidian", defaultMessage: "A vault" },
  notion: {
    id: "libraryImport.sourceDescription.notion",
    defaultMessage: "An export from Notion, as HTML or Markdown",
  },
  evernote: {
    id: "libraryImport.sourceDescription.evernote",
    defaultMessage: "Notebooks exported from Evernote",
  },
  markdown: {
    id: "libraryImport.sourceDescription.markdown",
    defaultMessage: "A folder of Markdown notes",
  },
});

const SOURCE_ACTIONS = defineMessages({
  obsidian: { id: "libraryImport.sourceAction.obsidian", defaultMessage: "Choose vault" },
  notion: { id: "libraryImport.sourceAction.notion", defaultMessage: "Choose export" },
  evernote: { id: "libraryImport.sourceAction.evernote", defaultMessage: "Choose notebooks" },
  markdown: { id: "libraryImport.sourceAction.markdown", defaultMessage: "Choose folder" },
});

export const librarySourceLabel = (kind: LibraryImportSourceKind, intl: IntlShape): string =>
  intl.formatMessage(SOURCE_MESSAGES[kind]);

export const librarySourceDescription = (kind: LibraryImportSourceKind, intl: IntlShape): string =>
  intl.formatMessage(SOURCE_DESCRIPTIONS[kind]);

export const librarySourceAction = (kind: LibraryImportSourceKind, intl: IntlShape): string =>
  intl.formatMessage(SOURCE_ACTIONS[kind]);

const NOTICE_MESSAGES: Record<LibraryImportNoticeCode, MessageDescriptor> = defineMessages({
  unresolved_link: {
    id: "libraryImport.notice.unresolvedLink",
    defaultMessage:
      "{count, plural, one {# link points} other {# links point}} to notes the source doesn’t have. They stay as text.",
  },
  unsupported_embed: {
    id: "libraryImport.notice.unsupportedEmbed",
    defaultMessage:
      "{count, plural, one {# embed can’t be shown in place and becomes a link} other {# embeds can’t be shown in place and become links}}.",
  },
  live_query: {
    id: "libraryImport.notice.liveQuery",
    defaultMessage:
      "{count, plural, one {# live query stays as code and no longer runs} other {# live queries stay as code and no longer run}}.",
  },
  footnotes: {
    id: "libraryImport.notice.footnotes",
    defaultMessage:
      "Footnotes in {count, plural, one {# note become a list} other {# notes become lists}} at the end of the Page.",
  },
  columns_flattened: {
    id: "libraryImport.notice.columnsFlattened",
    defaultMessage:
      "Columns in {count, plural, one {# page are} other {# pages are}} laid out one after another.",
  },
  computed_value_copied: {
    id: "libraryImport.notice.computedValueCopied",
    defaultMessage:
      "{count, plural, one {# formula or rollup value is} other {# formula and rollup values are}} copied as exported and won’t update.",
  },
  property_became_text: {
    id: "libraryImport.notice.propertyBecameText",
    defaultMessage:
      "{count, plural, one {# property becomes} other {# properties become}} text, such as people, links and emails.",
  },
  relation_outside_import: {
    id: "libraryImport.notice.relationOutsideImport",
    defaultMessage:
      "{count, plural, one {# relation points} other {# relations point}} outside this export and {count, plural, one {is} other {are}} left out.",
  },
  encrypted_content: {
    id: "libraryImport.notice.encryptedContent",
    defaultMessage:
      "{count, plural, one {# encrypted section can’t be read and stays} other {# encrypted sections can’t be read and stay}} as a placeholder.",
  },
  missing_attachment: {
    id: "libraryImport.notice.missingAttachment",
    defaultMessage:
      "{count, plural, one {# file a note uses is} other {# files notes use are}} missing from the source.",
  },
  file_too_large: {
    id: "libraryImport.notice.fileTooLarge",
    defaultMessage:
      "{count, plural, one {# file is} other {# files are}} larger than 64 MB and won’t be copied.",
  },
  note_too_large: {
    id: "libraryImport.notice.noteTooLarge",
    defaultMessage:
      "{count, plural, one {# note is} other {# notes are}} too large to read and won’t be imported.",
  },
  unreadable_file: {
    id: "libraryImport.notice.unreadableFile",
    defaultMessage: "{count, plural, one {# file} other {# files}} couldn’t be read.",
  },
  unsupported_block: {
    id: "libraryImport.notice.unsupportedBlock",
    defaultMessage:
      "{count, plural, one {# block has} other {# blocks have}} no equivalent in Nodex and {count, plural, one {becomes} other {become}} plain text.",
  },
  unreadable_drawing: {
    id: "libraryImport.notice.unreadableDrawing",
    defaultMessage:
      "{count, plural, one {# drawing} other {# drawings}} couldn’t be read and won’t be imported.",
  },
  page_decoration_dropped: {
    id: "libraryImport.notice.pageDecorationDropped",
    defaultMessage:
      "Icons and covers of {count, plural, one {# page} other {# pages}} aren’t kept.",
  },
});

export const libraryImportNoticeMessage = (
  code: LibraryImportNoticeCode,
  count: number,
  intl: IntlShape,
): string => intl.formatMessage(NOTICE_MESSAGES[code], { count });

/** The file name a source path ends in, for compact notice samples. */
export const sourcePathLeaf = (path: string): string => path.split("/").at(-1) ?? path;

/** The folder a source path sits in, or `null` at the source's top level. */
export const sourcePathFolder = (path: string): string | null => {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : null;
};
