import { z } from "zod";
import type { BrowserDownloadRecord, BrowserDownloadStatus } from "../../shared/browser-download";

const MAX_RECORDS = 1_000;

const BrowserDownloadRecordSchema = z
  .object({
    id: z.string().min(1).max(512),
    browserConversationId: z.string().min(1).max(512),
    browserViewScopeId: z.string().min(1).max(512),
    browserTabId: z.string().min(1).max(512),
    fileName: z.string().min(1).max(2_048),
    savePath: z.string().min(1).max(16_384),
    sourceOrigin: z.string().min(1).max(16_384),
    status: z.enum(["starting", "progressing", "paused", "completed", "cancelled", "interrupted"]),
    receivedBytes: z.number().finite().nonnegative(),
    totalBytes: z.number().finite().nonnegative(),
    startedAt: z.number().finite().nonnegative(),
    updatedAt: z.number().finite().nonnegative(),
    completedAt: z.number().finite().nonnegative().optional(),
    interruptReason: z.string().max(2_048).optional(),
  })
  .strict();

const BrowserDownloadFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    // Each is read on its own, so one that cannot be read does not take the others with it.
    downloads: z.array(z.unknown()),
  })
  .strict();

/** Every download, by its ID, in the order they started. */
export type BrowserDownloads = ReadonlyMap<string, BrowserDownloadRecord>;

export const isDownloadUnderWay = ({ status }: { status: BrowserDownloadStatus }): boolean =>
  status === "starting" || status === "progressing" || status === "paused";

/** Reads what an earlier run left. A download that was under way ended with that run. */
export const decodeBrowserDownloads = (contents: string): BrowserDownloads =>
  new Map(
    BrowserDownloadFileSchema.parse(JSON.parse(contents))
      .downloads.flatMap((download) => BrowserDownloadRecordSchema.safeParse(download).data ?? [])
      .sort((left, right) => left.startedAt - right.startedAt)
      .map((download) => [
        download.id,
        isDownloadUnderWay(download) ? { ...download, status: "interrupted" as const } : download,
      ]),
  );

export const encodeBrowserDownloads = (downloads: BrowserDownloads): string =>
  `${JSON.stringify({ schemaVersion: 1, downloads: [...downloads.values()] })}\n`;

/** Adds a download, and lets go of the oldest finished ones beyond the limit. */
export const withDownload = (
  downloads: BrowserDownloads,
  record: BrowserDownloadRecord,
): BrowserDownloads => {
  const next = new Map(downloads).set(record.id, record);
  for (const [id, download] of next) {
    if (next.size <= MAX_RECORDS) break;
    if (!isDownloadUnderWay(download)) next.delete(id);
  }
  return next;
};
