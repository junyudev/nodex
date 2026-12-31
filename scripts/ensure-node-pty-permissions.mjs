import fs from "node:fs";
import path from "node:path";

// Only the source build includes the shutdown fix. A missing rebuild would otherwise
// silently fall back to the package's prebuilt addon on macOS and Windows.
const release = path.resolve("node_modules/node-pty/build/Release");
const addons = process.platform === "win32" ? ["pty", "conpty", "conpty_console_list"] : ["pty"];
for (const addon of addons) fs.accessSync(path.join(release, `${addon}.node`), fs.constants.R_OK);
if (process.platform === "darwin") fs.chmodSync(path.join(release, "spawn-helper"), 0o755);
