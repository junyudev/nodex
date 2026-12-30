import { defineRule } from "@oxlint/plugins";
import { getPropertyName, unwrapExpression } from "../utils.ts";

const PANELS = new Set([
  "showOpenDialog",
  "showOpenDialogSync",
  "showSaveDialog",
  "showSaveDialogSync",
]);

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Ask for files where a choice is told from a panel that was put away." },
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/");
    if (
      !/(?:^|\/)src\/main\//u.test(filename) &&
      !/(?:^|\/)scripts\/fixtures\/tooling\/nodex\/file-panel-/u.test(filename)
    )
      return {};
    if (/\.(?:node\.)?(?:test|integration)(?:-support)?\.[cm]?[jt]sx?$/u.test(filename)) return {};
    if (filename.endsWith("/src/main/platform/electron/ElectronFilePanels.ts")) return {};
    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (callee?.type !== "MemberExpression") return;
        const method = getPropertyName(callee.property);
        if (!method || !PANELS.has(method)) return;
        context.report({
          node,
          message:
            "Ask with ElectronDesktop.chooseFiles or chooseDestination: Electron reports a panel that went away with its window as if someone had pressed its button.",
        });
      },
    };
  },
});
