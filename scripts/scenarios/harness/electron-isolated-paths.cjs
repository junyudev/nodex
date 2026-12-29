const { app } = require("electron");
const { mkdirSync } = require("node:fs");
const { isAbsolute, join } = require("node:path");

const take = (name) => {
  const directory = process.env[name];
  delete process.env[name];
  if (directory !== undefined && !isAbsolute(directory)) {
    throw new Error(`${name} must be an absolute directory`);
  }
  return directory;
};
if (process.type !== "browser") throw new Error("Only Electron's main process has these paths");

const scenarioDownloads = take("NODEX_INTERNAL_SCENARIO_DOWNLOADS");
const scenarioHome = take("NODEX_INTERNAL_SCENARIO_HOME");

const moveFolder = (name, directory) => {
  mkdirSync(directory, { recursive: true });
  app.setPath(name, directory);
};
// A file that a page sends never lands among the person's own, whichever home the scenario uses.
if (scenarioDownloads) moveFolder("downloads", scenarioDownloads);
if (scenarioHome) {
  app.setPath("home", scenarioHome);
  moveFolder("documents", join(scenarioHome, "Documents"));
  process.env.HOME = scenarioHome;
}
