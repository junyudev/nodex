import { MOD_UI_ELEMENTS, type ModUiElementSpec, type ModUiOption } from "./elements";
import { modUiText, type ModUiNode, type ModUiTree } from "./tree";

/**
 * A drawn view as text, for an author who cannot see it. It reads like the JSX that made it, so an
 * Agent can compare the two and name an element to act on.
 */

const MAX_LENGTH = 30_000;
const MAX_OPTIONS = 12;

const specOf = ({ type }: ModUiNode): ModUiElementSpec | undefined =>
  type === "Group" ? undefined : MOD_UI_ELEMENTS[type];

const isOptions = (value: unknown): value is readonly ModUiOption[] => Array.isArray(value);

function attribute(name: string, value: unknown): string {
  if (value === true) return name;
  if (typeof value === "string")
    return `${name}=${value.startsWith("data:") ? '"(image)"' : JSON.stringify(value)}`;
  if (!isOptions(value)) return `${name}={${JSON.stringify(value)}}`;
  const shown = value
    .slice(0, MAX_OPTIONS)
    .map((option) =>
      option.value === option.label ? option.value : `${option.value}: ${option.label}`,
    );
  const more = value.length - shown.length;
  return `${name}={[${shown.join(", ")}${more > 0 ? `, … ${more} more` : ""}]}`;
}

function outlineNode(node: ModUiNode | string, indent: string): string {
  if (typeof node === "string") return indent + node;
  const attributes = Object.entries(node.props).map(([name, value]) => attribute(name, value));
  const open = [node.type, ...attributes].join(" ");
  if (node.children.length === 0) return `${indent}<${open} />`;
  const inline = node.children.every((child) => typeof child === "string");
  return inline
    ? `${indent}<${open}>${modUiText(node.children)}</${node.type}>`
    : [
        `${indent}<${open}>`,
        ...node.children.map((child) => outlineNode(child, `${indent}  `)),
        `${indent}</${node.type}>`,
      ].join("\n");
}

export function outlineModUi(tree: ModUiTree): string {
  const text = tree.map((node) => outlineNode(node, "")).join("\n");
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}\n… cut off` : text;
}

/** Something a person could do in the view: an element, and the events the view listens to. */
export interface ModUiTarget {
  readonly node: ModUiNode;
  readonly name: string;
  readonly events: readonly string[];
}

/** What a person calls an element: its label or title, or else the text in it. */
const nameOf = ({ props, children }: ModUiNode): string => {
  for (const prop of ["label", "title"] as const)
    if (typeof props[prop] === "string") return props[prop];
  return modUiText(children).trim();
};

export const modUiTargets = (tree: ModUiTree): readonly ModUiTarget[] =>
  tree.flatMap((node) => {
    if (typeof node === "string") return [];
    const events = Object.entries(specOf(node)?.props ?? {}).flatMap(([name, spec]) =>
      spec.kind === "event" && node.props[name] === true ? [name] : [],
    );
    const inside = modUiTargets(node.children);
    return events.length > 0 ? [{ node, name: nameOf(node), events }, ...inside] : inside;
  });

/** One thing a person does in the view, by the names its author gave things. */
export interface ModUiStep {
  readonly target: string;
  readonly event?: string;
  readonly value?: string | boolean;
}

export type ModUiStepRead =
  | {
      readonly status: "ready";
      readonly node: ModUiNode;
      /** What the element sends, in order. */
      readonly events: readonly { readonly name: string; readonly value?: string | boolean }[];
    }
  | { readonly status: "impossible"; readonly message: string };

/** Finds the element a step means, and what a person's action would make it send. */
export function readModUiStep(tree: ModUiTree, step: ModUiStep): ModUiStepRead {
  const impossible = (message: string): ModUiStepRead => ({ status: "impossible", message });
  const targets = modUiTargets(tree);
  const wanted = step.target.trim().toLowerCase();
  const named =
    targets.find(({ name }) => name === step.target.trim()) ??
    targets.find(({ name }) => name.toLowerCase() === wanted) ??
    targets.find(({ name }) => wanted !== "" && name.toLowerCase().includes(wanted));
  if (!named) {
    const available = targets
      .slice(0, 30)
      .map(({ node, name, events }) => `${node.type} "${name}" (${events.join(", ")})`);
    return impossible(
      `Nothing called "${step.target}" takes an action now. ${
        available.length > 0 ? `These do: ${available.join("; ")}.` : "Nothing in the view does."
      }`,
    );
  }
  const { node, name, events } = named;
  const typed = events.includes("onChange");
  const event = step.event ?? (typed ? "onChange" : events.length === 1 ? events[0] : undefined);
  if (event === undefined || !events.includes(event))
    return impossible(
      `${node.type} "${name}" listens to ${events.join(" and ")}. Name one as the step’s event.`,
    );
  if (node.props.disabled === true) return impossible(`${node.type} "${name}" is disabled.`);

  const spec = specOf(node)?.props[event];
  if (spec?.kind !== "event" || spec.value === "none")
    return { status: "ready", node, events: [{ name: event }] };
  if (spec.value === "flag") {
    const value = step.value ?? node.props.checked !== true;
    return typeof value === "boolean"
      ? { status: "ready", node, events: [{ name: event, value }] }
      : impossible(`${node.type} "${name}" takes true or false as the step’s value.`);
  }
  if (event === "onSubmit") {
    const value = String(step.value ?? node.props.value ?? "");
    // A person types before pressing Enter.
    const typing = typed && step.value !== undefined ? [{ name: "onChange", value }] : [];
    return { status: "ready", node, events: [...typing, { name: event, value }] };
  }
  const { value } = step;
  if (typeof value !== "string")
    return impossible(`${node.type} "${name}" needs the text to send as the step’s value.`);
  const { options } = node.props;
  if (!isOptions(options)) return { status: "ready", node, events: [{ name: event, value }] };
  const option =
    options.find((candidate) => candidate.value === value) ??
    options.find((candidate) => candidate.label === value);
  return option
    ? { status: "ready", node, events: [{ name: event, value: option.value }] }
    : impossible(`${node.type} "${name}" has no option "${value}".`);
}
