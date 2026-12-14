import { defineRule } from "@oxlint/plugins";
import { getPropertyName, unwrapExpression } from "../utils.ts";

const FS_MODULES = new Set(["fs", "fs/promises", "node:fs", "node:fs/promises"]);
const RENAMES = new Set(["rename", "renameSync"]);
const MESSAGE =
  "Rename with renamePath or renamePathSync from windows-file-holds so the move outlasts a Windows scanner briefly holding the file.";

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Rename Node paths through the policy that outlasts Windows file holds." },
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/");
    if (
      !/(?:^|\/)(?:src\/main|packages\/agent-runtime\/src)\//u.test(filename) &&
      !/(?:^|\/)scripts\/fixtures\/tooling\/nodex\/bare-rename-/u.test(filename)
    )
      return {};
    if (/\.(?:node\.)?test(?:-support)?\.[cm]?[jt]sx?$|\.testkit\.|\/testkit\//u.test(filename))
      return {};
    // Bindings that name a Node file system module or its promises namespace.
    const modules = new Set<string>();
    return {
      ImportDeclaration(node) {
        if (!FS_MODULES.has(String(node.source.value))) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") {
            modules.add(specifier.local.name);
            continue;
          }
          const imported = getPropertyName(specifier.imported);
          if (imported === "promises") modules.add(specifier.local.name);
          if (imported && RENAMES.has(imported))
            context.report({ node: specifier, message: MESSAGE });
        }
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (callee?.type !== "MemberExpression") return;
        const method = getPropertyName(callee.property);
        if (!method || !RENAMES.has(method)) return;
        let object = unwrapExpression(callee.object);
        if (object?.type === "MemberExpression" && getPropertyName(object.property) === "promises")
          object = unwrapExpression(object.object);
        if (object?.type === "Identifier" && modules.has(object.name))
          context.report({ node, message: MESSAGE });
      },
    };
  },
});
