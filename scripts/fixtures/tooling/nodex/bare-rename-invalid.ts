import * as fs from "node:fs";
import { promises as fsp, rename, renameSync } from "node:fs";
import * as fsPromises from "node:fs/promises";

export async function publish(staged: string, target: string): Promise<void> {
  fs.renameSync(staged, target);
  await fsp.rename(staged, target);
  await fsPromises.rename(staged, target);
  rename(staged, target, () => {});
  renameSync(staged, target);
}
