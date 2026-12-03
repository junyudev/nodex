import type { components } from "@nodex/core-protocol";
import type {
  LibraryImportDetail,
  LibraryImportNotice,
  LibraryImportOutlineNode,
  LibraryImportPreviewResult,
  LibraryImportSummary,
} from "../../shared/library-import";
import type { LibraryImportReadValue } from "./types";

type CoreImportSummary = components["schemas"]["ImportSummary"];
type CoreImportOutlineNode = components["schemas"]["ImportOutlineNode"];
type CoreImportNotice = components["schemas"]["ImportNotice"];

export type LibraryImportReadResult =
  | { readonly kind: "import_preview"; readonly value: LibraryImportPreviewResult }
  | { readonly kind: "imports"; readonly items: readonly LibraryImportSummary[] }
  | { readonly kind: "import"; readonly value: LibraryImportDetail };

export const mapImportSummary = (value: CoreImportSummary): LibraryImportSummary => ({
  importId: value.import_id,
  kind: value.kind,
  sourceName: value.source_name,
  sourcePath: value.source_path,
  destination:
    value.destination.kind === "page"
      ? { kind: "page", pageId: value.destination.page_id }
      : { kind: "library" },
  state: value.state,
  rootPageId: value.root_page_id ?? null,
  progress: value.progress,
  error: value.error ?? null,
  createdAt: value.created_at,
  updatedAt: value.updated_at,
  finishedAt: value.finished_at ?? null,
});

const mapImportNotice = ({ code, count, samples }: CoreImportNotice): LibraryImportNotice => ({
  code,
  count,
  samples: samples.map((sample) => ({
    path: sample.path,
    pageId: sample.page_id ?? null,
    detail: sample.detail ?? null,
  })),
});

const mapOutlineNode = (node: CoreImportOutlineNode): LibraryImportOutlineNode => ({
  key: node.key,
  title: node.title,
  kind: node.kind,
  pages: node.pages,
  files: node.files,
  mode: node.mode,
  database: node.database
    ? {
        keepsFolderPage: node.database.keeps_folder_page,
        tracksWork: node.database.tracks_work,
        properties: node.database.properties,
      }
    : null,
  skippedByDefault: node.skipped_by_default,
  children: node.children.map(mapOutlineNode),
});

const mapImportPreview = (
  value: components["schemas"]["ImportPreviewResult"],
): LibraryImportPreviewResult => {
  if (value.status === "failed") {
    return { ok: false, code: value.code, message: value.message };
  }
  const { preview } = value;
  const { file_bytes, unresolved_links, ...totals } = preview.outline.totals;
  return {
    ok: true,
    preview: {
      sourcePath: preview.source_path,
      kind: preview.kind,
      previous: preview.previous.map(mapImportSummary),
      outline: {
        name: preview.outline.name,
        root: mapOutlineNode(preview.outline.root),
        totals: { ...totals, fileBytes: file_bytes, unresolvedLinks: unresolved_links },
        notices: preview.outline.notices.map(mapImportNotice),
      },
    },
  };
};

export const mapLibraryImportRead = (result: LibraryImportReadValue): LibraryImportReadResult => {
  switch (result.kind) {
    case "import_preview":
      return { kind: result.kind, value: mapImportPreview(result.value) };
    case "imports":
      return { kind: result.kind, items: result.items.map(mapImportSummary) };
    case "import":
      return {
        kind: result.kind,
        value: {
          summary: mapImportSummary(result.value.summary),
          notices: result.value.notices.map(mapImportNotice),
          failures: result.value.failures.map((failure) => ({
            sourcePath: failure.source_path,
            pageId: failure.page_id ?? null,
            message: failure.message,
          })),
        },
      };
  }
};
