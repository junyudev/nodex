import {
  isModUiElement,
  isModUiIconName,
  MOD_UI_ELEMENTS,
  type ModUiElementName,
  type ModUiElementSpec,
  type ModUiOption,
  type ModUiPropSpec,
} from "./elements";

/**
 * Reads the tree a Mod's view sends into one Nodex can draw. The view is untrusted, and its author
 * is often an Agent trying things out, so a mistake costs only the element or prop it is in: an
 * unknown element still shows what it contains, and a prop Nodex cannot use is left out. Both are
 * reported.
 */
export const MOD_UI_LIMITS = { nodes: 2_000, depth: 32, text: 1_000_000, options: 500 } as const;

export interface ModUiNode {
  readonly id: number;
  /** `Group` stands for an element Nodex does not know; only its children are drawn. */
  readonly type: ModUiElementName | "Group";
  /** Checked against the element's spec. An event is `true` when the view listens to it. */
  readonly props: Readonly<Record<string, unknown>>;
  readonly children: readonly (ModUiNode | string)[];
}

export type ModUiTree = readonly (ModUiNode | string)[];

export type ModUiTreeRead =
  | { readonly status: "read"; readonly tree: ModUiTree; readonly problems: readonly string[] }
  /** Too large, or not a tree. Nodex keeps what it showed before. */
  | { readonly status: "rejected"; readonly message: string };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)[;,]/u;
const LINK = /^(?:https?|nodex|mailto):/iu;

class TreeRejected extends Error {}

/** The value Nodex draws for a prop, or `undefined` when it cannot use what the view sent. */
function readProp(spec: ModUiPropSpec, value: unknown): unknown {
  switch (spec.kind) {
    case "text":
      return typeof value === "string" || typeof value === "number"
        ? String(value).slice(0, spec.max)
        : undefined;
    case "number": {
      const number = typeof value === "string" && value.trim() ? Number(value) : value;
      return typeof number === "number" && Number.isFinite(number) && number >= (spec.min ?? 0)
        ? number
        : undefined;
    }
    case "flag":
      return typeof value === "boolean" ? value : undefined;
    case "event":
      return value === true ? true : undefined;
    case "choice":
      return spec.values.find((candidate) => candidate === value);
    case "icon":
      return typeof value === "string" && (isModUiIconName(value) || IMAGE.test(value))
        ? value
        : undefined;
    case "image":
      return typeof value === "string" && IMAGE.test(value) ? value : undefined;
    case "link":
      return typeof value === "string" && value.length <= 8_192 && LINK.test(value)
        ? value
        : undefined;
    case "options":
      return readOptions(value);
  }
}

function readOptions(value: unknown): readonly ModUiOption[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const options = new Map<string, ModUiOption>();
  for (const item of value.slice(0, MOD_UI_LIMITS.options)) {
    const option: unknown = item;
    const record = isRecord(option) ? option : { value: option, label: option };
    const key = readProp({ kind: "text", doc: "", max: 1_000 }, record.value);
    if (typeof key !== "string" || options.has(key)) continue;
    const label = readProp({ kind: "text", doc: "", max: 1_000 }, record.label ?? key);
    const icon = readProp({ kind: "icon", doc: "" }, record.icon);
    options.set(key, {
      value: key,
      label: typeof label === "string" ? label : key,
      ...(typeof icon === "string" && { icon }),
    });
  }
  return [...options.values()];
}

const EXPECTED: Readonly<Record<ModUiPropSpec["kind"], string>> = {
  text: "text",
  number: "a number",
  flag: "true or false",
  event: "a function",
  choice: "one of the listed values",
  icon: "an icon name or an imported image",
  image: "an imported image or a data URL",
  link: "an https:, nodex: or mailto: address",
  options: "a list of { value, label }",
};

/** What the view sent, when that is short enough to help its author find it. */
function sentValue(value: unknown): string {
  const text = typeof value === "object" ? undefined : JSON.stringify(value);
  return text && text.length <= 80 ? `, not ${text}` : "";
}

/** Words an author may carry over from HTML, with what to use here. */
function unknownElement(type: string): string {
  return /^[a-z]/u.test(type)
    ? `<${type}> is HTML. Use Nodex elements such as Stack, Row and Text.`
    : `<${type}> is not an element Nodex knows.`;
}

function unknownProp(element: string, prop: string): string {
  return prop === "className" || prop === "style"
    ? `${element} takes no ${prop}. Nodex decides how elements look.`
    : `${element} has no "${prop}".`;
}

const sameValue = (a: unknown, b: unknown) =>
  Object.is(a, b) || (Array.isArray(a) && JSON.stringify(a) === JSON.stringify(b));

function sameNode(a: ModUiNode, b: ModUiNode): boolean {
  const keys = Object.keys(a.props);
  return (
    a.type === b.type &&
    keys.length === Object.keys(b.props).length &&
    keys.every((key) => sameValue(a.props[key], b.props[key])) &&
    a.children.length === b.children.length &&
    a.children.every((child, index) => child === b.children[index])
  );
}

function indexNodes(tree: ModUiTree, nodes = new Map<number, ModUiNode>()) {
  for (const node of tree) {
    if (typeof node === "string") continue;
    nodes.set(node.id, node);
    indexNodes(node.children, nodes);
  }
  return nodes;
}

/** Unchanged nodes keep the identity they had in `previous`, so Nodex draws only what changed. */
export function readModUiTree(value: unknown, previous: ModUiTree = []): ModUiTreeRead {
  const earlier = indexNodes(previous);
  const seen = new Set<number>();
  const problems = new Set<string>();
  let text = 0;

  const addText = (length: number) => {
    text += length;
    if (text > MOD_UI_LIMITS.text)
      throw new TreeRejected("The view holds too much text for Nodex to draw.");
  };

  const readChildren = (children: unknown, depth: number): ModUiTree => {
    if (children === undefined) return [];
    if (!Array.isArray(children)) throw new TreeRejected("The view sent an invalid tree.");
    return children.map((child: unknown) => {
      if (typeof child !== "string") return readNode(child, depth);
      addText(child.length);
      return child;
    });
  };

  const readNode = (raw: unknown, depth: number): ModUiNode => {
    if (!isRecord(raw) || typeof raw.t !== "string" || !Number.isSafeInteger(raw.i))
      throw new TreeRejected("The view sent an invalid tree.");
    const id = raw.i as number;
    if (seen.has(id)) throw new TreeRejected("The view sent an invalid tree.");
    seen.add(id);
    if (seen.size > MOD_UI_LIMITS.nodes)
      throw new TreeRejected(
        `The view has more than ${MOD_UI_LIMITS.nodes} elements. Show part of the data at a time.`,
      );
    if (depth > MOD_UI_LIMITS.depth)
      throw new TreeRejected(`The view nests elements more than ${MOD_UI_LIMITS.depth} deep.`);

    const children = readChildren(raw.c, depth + 1);
    const name = raw.t;
    if (!isModUiElement(name)) {
      problems.add(unknownElement(name));
      return share({ id, type: "Group", props: {}, children });
    }
    const spec: ModUiElementSpec = MOD_UI_ELEMENTS[name];
    const props: Record<string, unknown> = {};
    for (const [key, sent] of Object.entries(isRecord(raw.p) ? raw.p : {})) {
      if (sent === undefined || sent === null) continue;
      const prop = Object.hasOwn(spec.props, key) ? spec.props[key] : undefined;
      if (!prop) {
        problems.add(unknownProp(name, key));
        continue;
      }
      const read = readProp(prop, sent);
      if (read === undefined)
        problems.add(
          `${name} "${key}" expects ${
            prop.kind === "choice"
              ? `one of ${prop.values.map((choice) => `"${choice}"`).join(", ")}`
              : EXPECTED[prop.kind]
          }${sentValue(sent)}.`,
        );
      else {
        if (typeof read === "string") addText(read.length);
        props[key] = read;
      }
    }
    for (const [key, prop] of Object.entries(spec.props))
      if (prop.required && props[key] === undefined) problems.add(`${name} needs "${key}".`);
    if (spec.content === "none" && children.length > 0) problems.add(`${name} shows no children.`);
    return share({ id, type: name, props, children: spec.content === "none" ? [] : children });
  };

  const share = (node: ModUiNode) => {
    const before = earlier.get(node.id);
    return before && sameNode(before, node) ? before : node;
  };

  try {
    const tree = readChildren(value, 1);
    const unchanged =
      tree.length === previous.length && tree.every((node, index) => node === previous[index]);
    return { status: "read", tree: unchanged ? previous : tree, problems: [...problems] };
  } catch (error) {
    if (error instanceof TreeRejected) return { status: "rejected", message: error.message };
    throw error;
  }
}

/** The text an element contains, without the elements around it. */
export const modUiText = (children: ModUiNode["children"]): string =>
  children.map((child) => (typeof child === "string" ? child : modUiText(child.children))).join("");
