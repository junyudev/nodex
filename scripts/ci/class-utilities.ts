import { __unstable__loadDesignSystem } from "@tailwindcss/node";
import { transform, type Selector } from "lightningcss";
import { Visitor, type Node } from "oxc-parser";

import { parseTypeScriptSource, sourcePosition, type SourcePosition } from "../lib/oxc-source";

export interface ClassUsage extends SourcePosition {
  readonly candidate: string;
  readonly path: string;
}

/** Names that hold classes. A singular `style` holds CSS declarations instead. */
const classNamePattern = /class(?:_?names?)?$|classes$|styles$|chrome$|palette$/i;
const classHelpers = new Set(["cn", "clsx", "classNames", "cx", "cva", "twMerge", "twJoin"]);

const nodeName = (node: Node | null | undefined): string | undefined => {
  if (node?.type === "Identifier" || node?.type === "JSXIdentifier") return node.name;
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "MemberExpression") return nodeName(node.property);
  return undefined;
};

/** Only class-bearing syntax is inspected; prose, selectors and comments are not class sources. */
export function extractClassCandidates(path: string, source: string): ClassUsage[] {
  const program = parseTypeScriptSource(path, source);
  const bindings = new Map<string, Node[]>();
  const roots: Node[] = [];
  const candidates = new Map<number, ClassUsage>();
  const visited = new Set<Node>();
  const visitedMembers = new Map<string, Set<Node>>();

  const bind = (name: string | undefined, node: Node | null | undefined): void => {
    if (!name || !node) return;
    bindings.set(name, [...(bindings.get(name) ?? []), node]);
    if (classNamePattern.test(name)) roots.push(node);
  };

  new Visitor({
    VariableDeclarator(node) {
      bind(nodeName(node.id), node.init);
    },
    FunctionDeclaration(node) {
      bind(node.id?.name, node.body);
    },
    JSXAttribute(node) {
      if (classNamePattern.test(nodeName(node.name) ?? "") && node.value) roots.push(node.value);
    },
    Property(node) {
      if (classNamePattern.test(nodeName(node.key) ?? "")) roots.push(node.value);
    },
    AssignmentExpression(node) {
      if (classNamePattern.test(nodeName(node.left) ?? "")) roots.push(node.right);
    },
    CallExpression(node) {
      const name = nodeName(node.callee);
      if (name && classHelpers.has(name)) roots.push(...node.arguments);
      if (node.callee.type !== "MemberExpression") return;
      if (nodeName(node.callee.object) === "classList") roots.push(...node.arguments);
      if (name === "setAttribute" && nodeName(node.arguments[0]) === "class") {
        roots.push(...node.arguments.slice(1));
      }
    },
  }).visit(program);

  const add = (text: string, offset: number, partialStart = false, partialEnd = false): void => {
    for (const match of text.matchAll(/\S+/gu)) {
      if (partialStart && match.index === 0) continue;
      if (partialEnd && match.index + match[0].length === text.length) continue;
      const start = offset + match.index;
      candidates.set(start, { candidate: match[0], path, ...sourcePosition(source, start) });
    }
  };

  const collect = (node: Node | null | undefined): void => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    switch (node.type) {
      case "Literal":
        if (typeof node.value === "string") add(node.value, node.start + 1);
        return;
      case "Identifier":
        bindings.get(node.name)?.forEach(collect);
        return;
      case "TemplateLiteral":
        node.quasis.forEach((quasi, index) => {
          add(quasi.value.raw, quasi.start, index > 0, index < node.quasis.length - 1);
        });
        node.expressions.forEach(collect);
        return;
      case "BinaryExpression":
        if (node.operator !== "+") return;
        // A concatenated edge is not a complete Tailwind candidate.
        for (const [part, left, right] of [
          [node.left, false, true],
          [node.right, true, false],
        ] as const) {
          if (part.type === "Literal" && typeof part.value === "string") {
            add(part.value, part.start + 1, left, right);
          }
        }
        return;
      case "ConditionalExpression":
        collect(node.consequent);
        collect(node.alternate);
        return;
      case "LogicalExpression":
        collect(node.left);
        collect(node.right);
        return;
      case "ArrayExpression":
        node.elements.forEach(collect);
        return;
      case "ObjectExpression":
        for (const property of node.properties) {
          if (property.type === "SpreadElement") {
            collect(property.argument);
            continue;
          }
          if (!property.computed && property.key.type === "Literal") collect(property.key);
          collect(property.value);
        }
        return;
      case "MemberExpression":
        collectMember(
          node.object,
          node.computed
            ? nodeName(node.property.type === "Literal" ? node.property : undefined)
            : nodeName(node.property),
        );
        return;
      case "CallExpression":
        if (classHelpers.has(nodeName(node.callee) ?? "")) node.arguments.forEach(collect);
        collect(node.callee);
        return;
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        collect(node.body);
        return;
      case "BlockStatement":
        node.body.forEach(collect);
        return;
      case "IfStatement":
        collect(node.consequent);
        collect(node.alternate);
        return;
      case "ReturnStatement":
      case "SpreadElement":
        collect(node.argument);
        return;
      case "JSXExpressionContainer":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
      case "ParenthesizedExpression":
        collect(node.expression);
        return;
    }
  };

  // Select named fields before following a table, so its labels and other
  // metadata do not become class sources merely because one field is a class.
  const collectMember = (object: Node, name: string | undefined): void => {
    if (!name) {
      collect(object);
      return;
    }
    const seen = visitedMembers.get(name) ?? new Set<Node>();
    if (seen.has(object)) return;
    seen.add(object);
    visitedMembers.set(name, seen);
    if (object.type === "Identifier") {
      bindings.get(object.name)?.forEach((value) => collectMember(value, name));
      return;
    }
    if (object.type === "TSAsExpression" || object.type === "TSSatisfiesExpression") {
      collectMember(object.expression, name);
      return;
    }
    if (object.type !== "ObjectExpression") {
      collect(object);
      return;
    }
    for (const property of object.properties) {
      if (property.type === "SpreadElement") collectMember(property.argument, name);
      else if (nodeName(property.key) === name) collect(property.value);
    }
  };

  roots.forEach(collect);
  return [...candidates.values()].sort(
    (left, right) => left.line - right.line || left.column - right.column,
  );
}

/** Read real selectors, including escaped variants, without mistaking comments for definitions. */
export function explicitCssClasses(
  stylesheets: readonly { path: string; css: string }[],
): Set<string> {
  const classes = new Set<string>();
  const collect = (selector: Selector): void => {
    for (const component of selector) {
      if (component.type === "class") classes.add(component.name);
      // `:is(.a, .b)` and its relatives style, or depend on, the classes they list.
      if (component.type !== "pseudo-class") continue;
      if (["is", "where", "not", "has"].includes(component.kind)) {
        (component as { selectors: Selector[] }).selectors.forEach(collect);
      }
    }
  };
  for (const { path, css } of stylesheets) {
    transform({
      filename: path,
      // An `@utility` body is opaque to Lightning CSS; as a rule, its nested selectors are read too.
      code: Buffer.from(css.replaceAll(/@utility\s+([\w-]+)(?=\s*\{)/g, ".$1")),
      // Lightning CSS does not understand Tailwind's @import source(...) extension.
      errorRecovery: true,
      visitor: { Selector: collect },
    });
  }
  return classes;
}

/** `hover:[&>svg]:icon-xs` is two variants and a class; colons inside brackets belong to a value. */
const splitVariants = (candidate: string): string[] =>
  candidate.match(/(?:\[[^\]]*\]|\([^)]*\)|[^:[(])+/g) ?? [];

/** Keep Tailwind's unstable API isolated here and cover it with compiler-backed tests. */
export async function createClassValidator(
  css: string,
  base: string,
  explicitClasses: ReadonlySet<string>,
) {
  const design = await __unstable__loadDesignSystem(css, { base });
  return {
    /**
     * Utilities that style nothing. A plain name Tailwind does not know, such as an editor or test
     * hook, passes; one with a known utility's root or a variant was meant to style something.
     */
    missing: (usages: readonly ClassUsage[]): ClassUsage[] => {
      const withoutStyle = (candidates: readonly string[]): string[] => {
        const undefinedNames = candidates.filter((candidate) => !explicitClasses.has(candidate));
        const generated = design.candidatesToCss(undefinedNames);
        return undefinedNames.filter((_, index) => generated[index] === null);
      };
      const meantAsUtility = (candidate: string): boolean => {
        const parsed = [...design.parseCandidate(candidate)];
        if (parsed.length > 0) {
          return parsed.some((utility) => utility.kind !== "functional" || utility.value !== null);
        }
        const parts = splitVariants(candidate);
        return (
          parts.length > 1 &&
          (withoutStyle(parts.slice(-1)).length === 0 || design.parseVariant(parts[0]!) !== null)
        );
      };
      const missing = new Set(
        withoutStyle([...new Set(usages.map(({ candidate }) => candidate))]).filter(meantAsUtility),
      );
      return usages.filter(({ candidate }) => missing.has(candidate));
    },
    /** Theme font sizes that a class merge takes for a color and removes beside a real one. */
    fontSizesLostBy: (merge: (classes: string) => string): string[] =>
      [...design.theme.namespace("--text").keys()]
        .filter((name) => name !== null && !name.includes("--") && !name.startsWith("color-"))
        .map((name) => `text-${name}`)
        .filter((size) => !merge(`${size} text-current`).split(" ").includes(size)),
  };
}
