// Holds execution's answers to the reads a window makes over its own connection, while its event
// loop keeps answering everything else. That is what a chat read stuck on a slow disk looks like
// from outside, and nothing Main asks for itself gives it away. The flag file's presence is the
// switch.
const fs = require("node:fs");
const { Server } = require("node:http");
const flag = process.env.NODEX_TEST_HELD_READS_FLAG;
if (flag && /[/\\]agent-runtime[/\\]entry\.mjs$/u.test(process.argv[1] ?? "")) {
  /** Writes waiting for the flag to go, in order. */
  const held = [];
  setInterval(() => {
    if (held.length === 0 || fs.existsSync(flag)) return;
    for (const { deliver } of held.splice(0)) deliver();
  }, 100).unref();

  const emit = Server.prototype.emit;
  Server.prototype.emit = function (event, ...args) {
    if (event === "upgrade") {
      const socket = args[1];
      const write = socket.write;
      let welcomed = false;
      socket.write = function (chunk, ...rest) {
        // Frames may not overtake one another, so a held one holds those behind it.
        if (welcomed && (fs.existsSync(flag) || held.some((entry) => entry.socket === socket))) {
          held.push({
            socket,
            deliver: () => socket.writable && write.call(socket, chunk, ...rest),
          });
          return true;
        }
        if (String(chunk).includes('"type":"welcome"')) welcomed = true;
        return write.call(socket, chunk, ...rest);
      };
    }
    return emit.call(this, event, ...args);
  };
}
