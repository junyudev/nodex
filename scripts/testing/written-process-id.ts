import { readFile } from "node:fs/promises";
import { expect } from "vite-plus/test";

/** The id that a process writes into a file, which exists for a moment before its content does. */
export async function writtenProcessId(file: string): Promise<number> {
  let id = 0;
  await expect
    .poll(async () => (id = Number(await readFile(file, "utf8").catch(() => ""))))
    .toBeGreaterThan(0);
  return id;
}
