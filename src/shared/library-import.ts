/**
 * Importing notes from other apps into the Library: what a person reviews before an import and
 * what they see while one runs. Core reads the chosen path and owns every import; these shapes
 * are the renderer's view of Core's import reads and commands.
 */

export type LibraryImportSourceKind = "obsidian" | "markdown" | "notion" | "evernote";

export const LIBRARY_IMPORT_SOURCE_KINDS = [
  "obsidian",
  "notion",
  "evernote",
  "markdown",
] as const satisfies readonly LibraryImportSourceKind[];

export type LibraryImportContainerKind = "root" | "folder" | "database" | "notebook";

/** What a container becomes: a Page of nested Pages, or a Database of rows. */
export type LibraryImportContainerMode = "pages" | "database";

export type LibraryImportPropertyKind =
  | "text"
  | "number"
  | "checkbox"
  | "select"
  | "multi_select"
  | "date"
  | "datetime"
  | "relation"
  | "tags"
  | "status";

export interface LibraryImportDatabaseSuggestion {
  /** Whether choosing Database keeps a Page to hold it. */
  readonly keepsFolderPage: boolean;
  /** Rows track work with a Status because the source has a workflow field. */
  readonly tracksWork: boolean;
  readonly properties: readonly {
    readonly name: string;
    readonly kind: LibraryImportPropertyKind;
  }[];
}

/** A folder, database or notebook of the source, with what it holds directly. */
export interface LibraryImportOutlineNode {
  /** The container's path in the source; empty for the source itself. */
  readonly key: string;
  readonly title: string;
  readonly kind: LibraryImportContainerKind;
  readonly pages: number;
  readonly files: number;
  readonly mode: LibraryImportContainerMode;
  /** Present when the container can become a Database. */
  readonly database: LibraryImportDatabaseSuggestion | null;
  readonly skippedByDefault: boolean;
  readonly children: readonly LibraryImportOutlineNode[];
}

export interface LibraryImportTotals {
  readonly pages: number;
  readonly databases: number;
  readonly files: number;
  readonly fileBytes: number;
  readonly canvases: number;
  readonly links: number;
  readonly unresolvedLinks: number;
}

export type LibraryImportNoticeCode =
  | "unresolved_link"
  | "unsupported_embed"
  | "live_query"
  | "footnotes"
  | "columns_flattened"
  | "computed_value_copied"
  | "property_became_text"
  | "relation_outside_import"
  | "encrypted_content"
  | "missing_attachment"
  | "file_too_large"
  | "note_too_large"
  | "unreadable_file"
  | "unsupported_block"
  | "unreadable_drawing"
  | "page_decoration_dropped";

export interface LibraryImportNoticeSample {
  readonly path: string;
  readonly pageId: string | null;
  readonly detail: string | null;
}

/** Something that will not come across exactly, grouped with a count and a few examples. */
export interface LibraryImportNotice {
  readonly code: LibraryImportNoticeCode;
  readonly count: number;
  readonly samples: readonly LibraryImportNoticeSample[];
}

export interface LibraryImportOutline {
  readonly name: string;
  readonly root: LibraryImportOutlineNode;
  readonly totals: LibraryImportTotals;
  readonly notices: readonly LibraryImportNotice[];
}

export type LibraryImportDestination =
  | { readonly kind: "library" }
  | { readonly kind: "page"; readonly pageId: string };

export type LibraryImportState = "planning" | "running" | "completed" | "canceled" | "failed";

export interface LibraryImportProgress {
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly pages: number;
  readonly databases: number;
  readonly files: number;
}

export interface LibraryImportSummary {
  readonly importId: string;
  readonly kind: LibraryImportSourceKind;
  readonly sourceName: string;
  readonly sourcePath: string;
  readonly destination: LibraryImportDestination;
  readonly state: LibraryImportState;
  readonly rootPageId: string | null;
  readonly progress: LibraryImportProgress;
  /** Why planning failed, in product language. */
  readonly error: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
}

export interface LibraryImportFailure {
  readonly sourcePath: string;
  readonly pageId: string | null;
  readonly message: string;
}

export interface LibraryImportDetail {
  readonly summary: LibraryImportSummary;
  readonly notices: readonly LibraryImportNotice[];
  readonly failures: readonly LibraryImportFailure[];
}

export interface LibraryImportPreview {
  readonly sourcePath: string;
  readonly kind: LibraryImportSourceKind;
  readonly outline: LibraryImportOutline;
  /** Earlier imports of the same source, newest first. */
  readonly previous: readonly LibraryImportSummary[];
}

export type LibraryImportPreviewFailureCode =
  | "not_found"
  | "unsupported"
  | "unreadable"
  | "too_large";

export type LibraryImportPreviewResult =
  | { readonly ok: true; readonly preview: LibraryImportPreview }
  | {
      readonly ok: false;
      readonly code: LibraryImportPreviewFailureCode;
      readonly message: string;
    };

/** The person's choices, as differences from the outline's defaults. */
export interface LibraryImportOptions {
  readonly modes: Readonly<Record<string, LibraryImportContainerMode>>;
  readonly skipped: readonly string[];
}

export interface LibraryImportStartInput {
  readonly sourcePath: string;
  readonly kind: LibraryImportSourceKind;
  readonly destination: LibraryImportDestination;
  readonly options: LibraryImportOptions;
}

export const isLibraryImportActive = (state: LibraryImportState): boolean =>
  state === "planning" || state === "running";
