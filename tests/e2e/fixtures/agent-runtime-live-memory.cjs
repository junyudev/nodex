// Tells a test what Agent execution still holds: SIGUSR2 collects its heap and writes the size down.
const fs = require("node:fs");
const v8 = require("node:v8");
const vm = require("node:vm");

const report = process.env.NODEX_TEST_LIVE_MEMORY_REPORT;
if (report && /[/\\]agent-runtime[/\\]entry\.mjs$/u.test(process.argv[1] ?? "")) {
  v8.setFlagsFromString("--expose-gc");
  const collect = vm.runInNewContext("gc");
  process.on("SIGUSR2", () => {
    collect();
    fs.writeFileSync(`${report}.tmp`, JSON.stringify(process.memoryUsage()));
    fs.renameSync(`${report}.tmp`, report);
  });
}
