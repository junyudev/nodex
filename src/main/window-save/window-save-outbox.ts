import { chmod, mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { syncDirectory, writeDurableJson } from "../durable-json-file";

const RECORD_FILE = "window.json";
const PICTURE_FILE = "window.png";
const MAX_RECORD_BYTES = 1024 * 1024;
const Id = z.uuid();

/** Everything a captured window needs to become its one Inbox message, now or after a restart. */
const WindowSaveRecordSchema = z.strictObject({
  version: z.literal(1),
  id: Id,
  pageId: Id,
  documentId: Id,
  capturedAt: z.number().int().nonnegative(),
  appName: z.string(),
  windowTitle: z.string().nullable(),
  hasPicture: z.boolean(),
  text: z.string(),
  textTruncated: z.boolean(),
  suggestOnRequest: z.boolean(),
  /**
   * The message as first sent. A repeat sends exactly this, whatever language or time zone the
   * computer has by then; Core would refuse other words under the same identity.
   */
  message: z
    .strictObject({ title: z.string(), body: z.string(), fileId: z.string().nullable() })
    .nullable(),
});
export type WindowSaveRecord = z.infer<typeof WindowSaveRecordSchema>;

/**
 * Captured windows on their way into the Inbox, one private folder each. A window leaves only once
 * its message is confirmed, so a failed save or a quit never loses what was captured.
 */
export class WindowSaveOutbox {
  constructor(private readonly root: string) {}

  #directory(id: string): string {
    return join(this.root, Id.parse(id));
  }

  /** Makes room for a capture and says where its picture goes. */
  async begin(id: string): Promise<string> {
    await mkdir(this.#directory(id), { recursive: true, mode: 0o700 });
    await chmod(this.root, 0o700);
    return join(this.#directory(id), PICTURE_FILE);
  }

  async keep(record: WindowSaveRecord): Promise<void> {
    const directory = this.#directory(record.id);
    if (record.hasPicture) {
      const picture = await open(join(directory, PICTURE_FILE), "r");
      try {
        await picture.sync();
      } finally {
        await picture.close();
      }
    }
    await writeDurableJson(join(directory, RECORD_FILE), record, MAX_RECORD_BYTES);
    await syncDirectory(this.root);
  }

  /** Whether a capture that failed on the way still left its picture. */
  async hasPicture(id: string): Promise<boolean> {
    const picture = await stat(join(this.#directory(id), PICTURE_FILE)).catch(() => null);
    return picture !== null && picture.size > 0;
  }

  async readPicture(id: string): Promise<Uint8Array> {
    return readFile(join(this.#directory(id), PICTURE_FILE));
  }

  async remove(id: string): Promise<void> {
    await rm(this.#directory(id), { recursive: true, force: true });
  }

  /** What an earlier run kept, oldest first. A folder a capture never finished holds no window. */
  async recover(): Promise<readonly WindowSaveRecord[]> {
    const names = await readdir(this.root).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    });
    const records: WindowSaveRecord[] = [];
    for (const name of names) {
      if (!Id.safeParse(name).success) continue;
      const json = await readFile(join(this.root, name, RECORD_FILE), "utf8").catch(() => null);
      if (json === null) {
        await this.remove(name);
        continue;
      }
      const record = WindowSaveRecordSchema.safeParse(parseJson(json));
      // A record this version cannot read stays on disk for one that can.
      if (record.success && record.data.id === name) records.push(record.data);
    }
    return records.sort((left, right) => left.capturedAt - right.capturedAt);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
