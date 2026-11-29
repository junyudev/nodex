import type { OrchestrationV2SubagentWorkflow } from "@nodex/runtime-contracts";
import { parseExpressionAt, type Expression } from "acorn";

export type ClaudeWorkflowMeta = Pick<
  OrchestrationV2SubagentWorkflow,
  "name" | "description" | "plan"
>;

type Literal = string | number | boolean | null | Literal[] | { [key: string]: Literal };

function readLiteral(node: Expression, depth = 0): Literal {
  if (depth > 16) throw new Error("Workflow metadata is too deeply nested");

  switch (node.type) {
    case "Literal": {
      const value = node.value;
      if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value))
      ) {
        return value;
      }
      break;
    }
    case "TemplateLiteral": {
      const cooked = node.quasis[0]?.value.cooked;
      if (node.expressions.length === 0 && typeof cooked === "string") return cooked;
      break;
    }
    case "UnaryExpression":
      if (
        node.operator === "-" &&
        node.argument.type === "Literal" &&
        typeof node.argument.value === "number" &&
        Number.isFinite(node.argument.value)
      ) {
        return -node.argument.value;
      }
      break;
    case "ArrayExpression":
      return node.elements.map((element) => {
        if (element === null || element.type === "SpreadElement")
          throw new Error("Expected a literal array element");
        return readLiteral(element, depth + 1);
      });
    case "ObjectExpression": {
      const entries = new Map<string, Literal>();
      for (const property of node.properties) {
        if (
          property.type !== "Property" ||
          property.computed ||
          property.kind !== "init" ||
          property.method ||
          property.shorthand
        ) {
          throw new Error("Expected a literal object property");
        }
        const { key } = property;
        const name =
          key.type === "Identifier" ? key.name : key.type === "Literal" ? key.value : null;
        if (typeof name !== "string" || name === "__proto__" || entries.has(name))
          throw new Error("Expected a unique literal property name");
        entries.set(name, readLiteral(property.value, depth + 1));
      }
      return Object.fromEntries(entries);
    }
  }
  throw new Error("Expected a literal value");
}

function isLiteralObject(value: Literal | undefined): value is { [key: string]: Literal } {
  return (
    value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value)
  );
}

function boundedText(value: Literal | undefined, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  return Array.from(value.trim()).slice(0, maxLength).join("").trimEnd() || undefined;
}

/**
 * The script's opening `export const meta =`, after any leading comments. A workflow script is a
 * function body, not a module: it awaits and returns at the top level, so only the declaration is
 * read and whatever follows it is never parsed.
 */
const META_OPENING =
  /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*export\s+const\s+meta\s*=\s*(?=\{)/u;

/** Reads the opening declaration as data. The rest of the script is never executed. */
export function parseClaudeWorkflowMeta(
  script: string | undefined,
): ClaudeWorkflowMeta | undefined {
  if (script === undefined || script.length > 1024 * 1024) return undefined;
  try {
    const opening = META_OPENING.exec(script);
    if (opening === null) return undefined;
    const declaration = parseExpressionAt(script, opening[0].length, { ecmaVersion: "latest" });
    if (declaration.type !== "ObjectExpression") return undefined;
    const literal = readLiteral(declaration);
    if (!isLiteralObject(literal)) return undefined;
    if (
      (literal.name !== undefined && typeof literal.name !== "string") ||
      (literal.description !== undefined && typeof literal.description !== "string")
    )
      return undefined;
    const name = boundedText(literal.name, 200);
    const description = boundedText(literal.description, 1000);
    const phases = literal.phases;
    if (phases !== undefined && !Array.isArray(phases)) return undefined;
    const plan = [];
    for (const phase of phases?.slice(0, 50) ?? []) {
      if (!isLiteralObject(phase)) return undefined;
      const title = boundedText(phase.title, 200);
      if (title === undefined || (phase.detail !== undefined && typeof phase.detail !== "string"))
        return undefined;
      const detail = boundedText(phase.detail, 500);
      plan.push({ title, ...(detail === undefined ? {} : { detail }) });
    }
    return {
      ...(name === undefined ? {} : { name }),
      ...(description === undefined ? {} : { description }),
      ...(plan.length === 0 ? {} : { plan }),
    };
  } catch {
    return undefined;
  }
}
