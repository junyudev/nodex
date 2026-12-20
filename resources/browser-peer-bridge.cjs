"use strict";

const { spawn } = require("node:child_process");
const net = require("node:net");

const [addonPath, socketPath] =
  process.argv[1] === __filename ? process.argv.slice(2) : process.argv.slice(1);
if (!addonPath || !socketPath) process.exit(64);

// The extension host accepts a signed `node` peer only when its immediate
// parent is also a runtime the host trusts. Nodex is not that parent, so this
// signed supervisor starts the connecting process as its own child first.
if (process.env.NODEX_BROWSER_PEER_CHILD !== "1") {
  const child = spawn(process.execPath, [__filename, addonPath, socketPath], {
    env: { ...process.env, NODEX_BROWSER_PEER_CHILD: "1" },
    stdio: "inherit",
  });
  const forward = (signal) => child.kill(signal);
  process.on("SIGTERM", () => forward("SIGTERM"));
  process.on("SIGINT", () => forward("SIGINT"));
  child.on("error", () => process.exit(2));
  child.on("exit", (code) => process.exit(code ?? 1));
  return;
}

function fail(stage, error) {
  const code = error && typeof error.code === "string" ? error.code : "error";
  process.stderr.write(`${stage}:${code}\n`);
  process.exit(2);
}

let addon;
try {
  addon = require(addonPath);
} catch (error) {
  fail("addon", error);
}
if (
  typeof addon.readPeerIdentity !== "function" ||
  typeof addon.readBrowserIdentity !== "function"
) {
  fail("addon", new Error("required exports are unavailable"));
}

const socket = net.createConnection(socketPath);
let connected = false;

socket.once("connect", () => {
  connected = true;
  const descriptor = socket._handle && socket._handle.fd;
  let host = null;
  let browser = null;
  try {
    host = addon.readPeerIdentity(descriptor);
  } catch {}
  try {
    browser = addon.readBrowserIdentity(descriptor);
  } catch {}
  process.stdout.write(`${JSON.stringify({ browser, host, version: 1 })}\n`);
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
});

socket.once("error", (error) => {
  if (connected) process.exit(0);
  const connectError = error.code ?? "unknown";
  process.stdout.write(`${JSON.stringify({ version: 1, connectError })}\n`, () => process.exit(2));
});

socket.once("close", () => {
  if (connected) process.exit(0);
});

process.stdin.once("end", () => socket.end());
process.stdin.on("error", () => process.exit(0));
process.stdout.on("error", () => process.exit(0));
