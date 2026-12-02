import { open } from "node:fs/promises";
import { constants } from "node:fs";

export const writeRegularFile = async (filePath: string, bytes: Uint8Array): Promise<void> => {
  const handle = await open(
    filePath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    if (!(await handle.stat()).isFile()) throw new Error("File output must be a regular file");
    await handle.truncate(0);
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
};
