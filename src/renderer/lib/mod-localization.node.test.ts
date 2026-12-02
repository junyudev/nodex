import { expect, test } from "vite-plus/test";
import { localizePluginApp } from "./mod-localization";
import type { PluginAppPresentation } from "../../shared/agent-plugins/app-binding";

test("resolves Mod labels by exact tag, primary language, then default", () => {
  const presentation: PluginAppPresentation = {
    pluginName: "Insights",
    entryTitle: "Overview",
    modViewId: "insights",
    localizations: {
      "zh-TW": { displayName: "統計" },
      zh: { displayName: "统计" },
      "zh-CN": { views: { insights: "概览" } },
      "en-GB": { displayName: "Statistics" },
    },
  };
  expect(localizePluginApp(presentation, "ZH-tw")).toEqual({
    pluginName: "統計",
    entryTitle: "概览",
  });
  expect(localizePluginApp(presentation, "zh-Hans")).toEqual({
    pluginName: "统计",
    entryTitle: "概览",
  });
  expect(localizePluginApp(presentation, "en-US")).toEqual({
    pluginName: "Statistics",
    entryTitle: "Overview",
  });
  expect(localizePluginApp(presentation, "fr-FR")).toEqual({
    pluginName: "Insights",
    entryTitle: "Overview",
  });
});
