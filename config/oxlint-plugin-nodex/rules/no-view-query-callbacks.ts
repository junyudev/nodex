import { defineRule, type Context, type ESTree } from "@oxlint/plugins";
import { bindingVariable, getPropertyName, importedBinding, unwrapExpression } from "../utils.ts";

const directHooks = new Set([
  "useQuery",
  "useInfiniteQuery",
  "useSuspenseQuery",
  "useSuspenseInfiniteQuery",
]);
const multipleHooks = new Set(["useQueries", "useSuspenseQueries"]);

function isDirectQueryArgument(context: Context, argument: ESTree.Node): boolean {
  const parent = argument.parent;
  if (parent?.type !== "CallExpression" || parent.arguments[0] !== argument) return false;
  const hook = importedBinding(context, parent.callee);
  return hook?.source === "@tanstack/react-query" && directHooks.has(hook.name ?? "");
}

function isQueryOptions(context: Context, options: ESTree.ObjectExpression): boolean {
  if (context.sourceCode.getScope(options).variableScope.type === "module") return false;
  if (isDirectQueryArgument(context, options)) return true;

  const declaration = options.parent;
  if (declaration?.type === "VariableDeclarator") {
    const references = bindingVariable(context, declaration.id)?.references ?? [];
    if (references.some(({ identifier }) => isDirectQueryArgument(context, identifier)))
      return true;
  }

  const hasKey = options.properties.some(
    (property) => property.type === "Property" && getPropertyName(property.key) === "queryKey",
  );
  if (!hasKey) return false;
  for (let ancestor: ESTree.Node | null = options.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.type !== "CallExpression" || ancestor.arguments.length === 0) continue;
    const hook = importedBinding(context, ancestor.callee);
    if (hook?.source === "@tanstack/react-query" && multipleHooks.has(hook.name ?? "")) return true;
  }
  return false;
}

function moduleValue(context: Context, value: ESTree.Node | null): boolean {
  if (value?.type === "ConditionalExpression")
    return (
      moduleValue(context, unwrapExpression(value.consequent)) &&
      moduleValue(context, unwrapExpression(value.alternate))
    );
  if (value?.type === "Literal") return true;
  if (value?.type !== "Identifier") return false;
  return value.name === "undefined" || bindingVariable(context, value)?.scope.type === "module";
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep mounted conversation views out of long-lived Query options." },
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/");
    if (
      !/(?:^|\/)src\/renderer\/features\/(?:local-conversation|review)\//u.test(filename) &&
      !/(?:^|\/)scripts\/fixtures\/tooling\/nodex\/view-query-/u.test(filename)
    )
      return {};
    if (/\.test(?:[-.]|$)/u.test(filename)) return {};
    return {
      Property(property) {
        const name = getPropertyName(property.key);
        if (
          name !== "queryFn" &&
          name !== "select" &&
          name !== "meta" &&
          name !== "placeholderData"
        )
          return;
        const options = property.parent;
        if (options?.type !== "ObjectExpression" || !isQueryOptions(context, options)) return;
        if (moduleValue(context, unwrapExpression(property.value))) return;
        context.report({
          node: property,
          message:
            "Use a module-level query reader or options factory so the cache cannot retain this view. Pass read inputs through the query key.",
        });
      },
    };
  },
});
