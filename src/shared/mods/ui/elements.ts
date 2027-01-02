import { MOD_UI_ICONS, type ModUiIconName } from "./icons";

/**
 * The elements a Mod's `ui` view is written in. Nodex draws them with its own components, so an
 * element says what something is and never how it looks. This table is the only definition: it
 * types the author's JSX, checks what a view sends, and becomes the reference in the authoring
 * guide.
 */

interface PropBase {
  readonly doc: string;
  readonly required?: true;
}
type TextProp = PropBase & { readonly kind: "text"; readonly max: number };
type NumberProp = PropBase & { readonly kind: "number"; readonly min?: number };
type FlagProp = PropBase & { readonly kind: "flag" };
type IconProp = PropBase & { readonly kind: "icon" };
type LinkProp = PropBase & { readonly kind: "link" };
type ImageProp = PropBase & { readonly kind: "image" };
type OptionsProp = PropBase & { readonly kind: "options" };
type ChoiceProp<Value extends string = string> = PropBase & {
  readonly kind: "choice";
  readonly values: readonly Value[];
};
type EventProp<Value extends EventValue = EventValue> = PropBase & {
  readonly kind: "event";
  readonly value: Value;
};
type EventValue = "none" | "text" | "flag";

export type ModUiPropSpec =
  | TextProp
  | NumberProp
  | FlagProp
  | IconProp
  | LinkProp
  | ImageProp
  | OptionsProp
  | ChoiceProp
  | EventProp;

/**
 * What an element contains: other elements, text that may hold inline elements, plain text only,
 * or nothing.
 */
type Content = "elements" | "inline" | "text" | "none";

export interface ModUiElementSpec {
  readonly doc: string;
  readonly content: Content;
  readonly props: Readonly<Record<string, ModUiPropSpec>>;
}

type Extra = { readonly required?: true; readonly max?: number };

const SHORT_TEXT = 1_000;
const LONG_TEXT = 200_000;

const text = <const E extends Extra>(doc: string, extra?: E) =>
  ({ kind: "text", doc, max: SHORT_TEXT, ...extra }) as TextProp & E;
const number = (doc: string, min?: number) =>
  ({ kind: "number", doc, ...(min === undefined ? {} : { min }) }) satisfies NumberProp;
const flag = (doc: string) => ({ kind: "flag", doc }) satisfies FlagProp;
const icon = (doc: string) => ({ kind: "icon", doc }) satisfies IconProp;
const link = (doc: string) => ({ kind: "link", doc }) satisfies LinkProp;
const choice = <const Value extends string>(doc: string, values: readonly Value[]) =>
  ({ kind: "choice", doc, values }) satisfies ChoiceProp<Value>;
const event = <const Value extends EventValue>(doc: string, value: Value) =>
  ({ kind: "event", doc, value }) satisfies EventProp<Value>;
const required = { required: true } as const;

const gap = choice("Space between children. Default `small`.", [
  "none",
  "tight",
  "small",
  "medium",
  "large",
]);
const tone = choice("Color by meaning.", [
  "default",
  "secondary",
  "tertiary",
  "info",
  "success",
  "warning",
  "danger",
]);
const disabled = flag("Cannot be used now.");
const options = { kind: "options", doc: "`[{ value, label, icon? }]`.", required: true } as const;
const hideLabel = flag("Keep the label for screen readers only.");

const defineElements = <const Table extends Record<string, ModUiElementSpec>>(table: Table) =>
  table;

export const MOD_UI_ELEMENTS = defineElements({
  Stack: {
    doc: "Children from top to bottom.",
    content: "elements",
    props: {
      gap,
      align: choice("Across the stack. Default `stretch`.", ["stretch", "start", "center", "end"]),
    },
  },
  Row: {
    doc: "Children side by side.",
    content: "elements",
    props: {
      gap,
      align: choice("Across the row. Default `center`.", ["center", "start", "end", "baseline"]),
      justify: choice("Along the row. Default `start`.", ["start", "center", "end", "between"]),
      wrap: flag("Continue on a new line when the row is full."),
    },
  },
  Grid: {
    doc: "Children in equal columns, fewer when the view is narrow.",
    content: "elements",
    props: { columns: number("Most columns side by side, 1 to 6. Default 2.", 1), gap },
  },
  Divider: { doc: "A hairline between parts.", content: "none", props: {} },
  Actions: {
    doc: "Controls for the whole view, wherever it is written. Nodex puts them in the section heading in the sidebar and at the top right elsewhere.",
    content: "elements",
    props: {},
  },
  Heading: {
    doc: "A title.",
    content: "inline",
    props: { level: number("1 to 3. Default 2.", 1) },
  },
  Text: {
    doc: "Text. It may contain Text, Link, Badge and Icon.",
    content: "inline",
    props: {
      size: choice("Default `medium`.", ["small", "medium", "large", "display"]),
      weight: choice("Default `regular`.", ["regular", "medium", "semibold"]),
      tone,
      numeric: flag("Digits of equal width, for values that change or line up."),
      lines: number("Cut off after this many lines.", 1),
    },
  },
  Link: {
    doc: "Opens an `https:` or `nodex:` address, or runs `onClick`.",
    content: "inline",
    props: { href: link("Address to open."), onClick: event("Runs instead of `href`.", "none") },
  },
  Markdown: {
    doc: "Markdown, drawn as in a chat. Images from the web are not loaded.",
    content: "text",
    props: {},
  },
  Code: {
    doc: "A block of code with a copy button.",
    content: "text",
    props: { language: text("Such as `ts`.") },
  },
  Badge: { doc: "A short state or category.", content: "text", props: { tone, icon: icon("") } },
  Icon: {
    doc: "One of Nodex's icons, or an imported image.",
    content: "none",
    props: {
      name: { ...icon("Icon name or image."), ...required },
      tone,
      label: text("What it means, for screen readers."),
    },
  },
  Image: {
    doc: "An image file the view imports, or a data URL.",
    content: "none",
    props: {
      src: { kind: "image", doc: "Imported image or data URL.", required: true },
      alt: text("What it shows.", required),
      width: number("Width in pixels.", 1),
      height: number("Height in pixels.", 1),
    },
  },
  Progress: {
    doc: "How far along something is. Without `value` it only shows that work is going on.",
    content: "none",
    props: {
      label: text("What is progressing.", required),
      value: number("Done so far.", 0),
      max: number("The whole. Default 100.", 0),
      tone,
    },
  },
  Spinner: {
    doc: "Something is loading.",
    content: "none",
    props: { label: text("What is loading.") },
  },
  Stat: {
    doc: "One number that matters, with its name.",
    content: "none",
    props: {
      label: text("What is counted.", required),
      value: text("The number as it should read.", required),
      detail: text("A comparison or unit."),
      tone,
    },
  },
  Button: {
    doc: "Runs an action. Its children are the label; an icon alone needs `label`.",
    content: "text",
    props: {
      onClick: event("Runs the action.", "none"),
      look: choice("Default `secondary`. Use one `primary` at most.", [
        "secondary",
        "primary",
        "plain",
        "danger",
      ]),
      icon: icon("Shown before the label."),
      label: text("Name of a button that shows only an icon."),
      disabled,
      busy: flag("The action is running."),
    },
  },
  Menu: {
    doc: "A button that opens MenuItem and MenuDivider children.",
    content: "elements",
    props: {
      label: text("What the menu is for.", required),
      icon: icon("Shown instead of the label. Default `more`."),
      disabled,
    },
  },
  MenuItem: {
    doc: "One choice in a Menu. Its children are the label.",
    content: "text",
    props: {
      onClick: event("Runs the choice.", "none"),
      href: link("Address to open."),
      icon: icon("Shown before the label."),
      checked: flag("The choice is on."),
      danger: flag("The choice destroys something."),
      disabled,
    },
  },
  MenuDivider: { doc: "A hairline between groups in a Menu.", content: "none", props: {} },
  Input: {
    doc: "A text field. Set `value` and update it from `onChange`, as in React.",
    content: "none",
    props: {
      label: text("What to type.", required),
      hideLabel,
      value: text("The current text.", { max: LONG_TEXT }),
      placeholder: text("An example while empty."),
      onChange: event("Receives the new text.", "text"),
      onSubmit: event("Receives the text on Enter.", "text"),
      type: choice("Default `text`.", ["text", "number", "search", "password"]),
      multiline: flag("Several lines. Enter adds a line; Cmd or Ctrl+Enter submits."),
      disabled,
      autoFocus: flag("Takes the keyboard when it appears in an open view."),
    },
  },
  Select: {
    doc: "One of several values, from a menu.",
    content: "none",
    props: {
      label: text("What is chosen.", required),
      hideLabel,
      value: text("The chosen value."),
      options,
      placeholder: text("Shown while nothing is chosen."),
      onChange: event("Receives the new value.", "text"),
      disabled,
    },
  },
  Switch: {
    doc: "Turns a setting on or off at once.",
    content: "none",
    props: {
      label: text("The setting.", required),
      hideLabel,
      detail: text("What it changes."),
      checked: flag("The setting is on."),
      onChange: event("Receives true or false.", "flag"),
      disabled,
    },
  },
  Checkbox: {
    doc: "Marks one thing as done or included.",
    content: "none",
    props: {
      label: text("What is marked.", required),
      hideLabel,
      checked: flag("It is marked."),
      onChange: event("Receives true or false.", "flag"),
      disabled,
    },
  },
  Tabs: {
    doc: "A few views of the same thing, side by side.",
    content: "none",
    props: {
      label: text("What the tabs divide.", required),
      value: text("The open tab."),
      options,
      onChange: event("Receives the value of the new tab.", "text"),
    },
  },
  List: {
    doc: "Item children. In the sidebar Nodex shows the first five and a Show more row.",
    content: "elements",
    props: { label: text("What the list holds.") },
  },
  Item: {
    doc: "A row of a List. Its children are controls at the end of the row.",
    content: "elements",
    props: {
      title: text("The thing itself. A long one wraps, except in the sidebar.", required),
      detail: text("One quiet line about it."),
      icon: icon("Shown before the title."),
      tone,
      selected: flag("It is the one shown now."),
      checked: flag("Shows a checkbox instead of the icon. A checked row is done and quiet."),
      onCheck: event("Receives true or false from the checkbox.", "flag"),
      href: link("Address the row opens."),
      onClick: event("Runs instead of `href`.", "none"),
    },
  },
  Empty: {
    doc: "Says that there is nothing yet. Its children are buttons that change that.",
    content: "elements",
    props: {
      title: text("What is missing.", required),
      detail: text("What to do about it."),
      icon: icon("Shown above the title."),
    },
  },
});

export type ModUiElementName = keyof typeof MOD_UI_ELEMENTS;
export type ModUiTone = (typeof tone.values)[number];

export interface ModUiOption {
  readonly value: string;
  readonly label: string;
  readonly icon?: string;
}

/** An icon name, or an imported image. */
export type ModUiIcon = ModUiIconName | `data:image/${string}`;

export const isModUiElement = (name: string): name is ModUiElementName =>
  Object.hasOwn(MOD_UI_ELEMENTS, name);
export const isModUiIconName = (name: string): name is ModUiIconName =>
  Object.hasOwn(MOD_UI_ICONS, name);

type Value<Spec extends ModUiPropSpec, Handler extends boolean> =
  Spec extends ChoiceProp<infer Choice>
    ? Choice
    : Spec extends EventProp<infer Payload>
      ? Handler extends true
        ? (
            ...values: Payload extends "text"
              ? [value: string]
              : Payload extends "flag"
                ? [checked: boolean]
                : []
          ) => unknown
        : true
      : Spec extends TextProp
        ? Handler extends true
          ? string | number
          : string
        : Spec extends NumberProp
          ? number
          : Spec extends FlagProp
            ? boolean
            : Spec extends IconProp
              ? ModUiIcon
              : Spec extends OptionsProp
                ? readonly ModUiOption[]
                : string;

type Specs<Name extends ModUiElementName> = (typeof MOD_UI_ELEMENTS)[Name]["props"];
type RequiredKeys<S> = {
  [Key in keyof S]: S[Key] extends { readonly required: true } ? Key : never;
}[keyof S];

/** An element's props as an author writes them. */
export type ModUiAuthorProps<Name extends ModUiElementName> = {
  readonly [Key in RequiredKeys<Specs<Name>>]: Value<
    Extract<Specs<Name>[Key], ModUiPropSpec>,
    true
  >;
} & {
  readonly [Key in Exclude<keyof Specs<Name>, RequiredKeys<Specs<Name>>>]?:
    | Value<Extract<Specs<Name>[Key], ModUiPropSpec>, true>
    | undefined;
};

/** An element's props as Nodex draws them: checked, and each one possibly missing. */
export type ModUiDrawnProps<Name extends ModUiElementName> = {
  readonly [Key in keyof Specs<Name>]?: Value<Extract<Specs<Name>[Key], ModUiPropSpec>, false>;
};

/** Values several elements share, listed once in the reference. */
const SHARED_CHOICES = new Map<ModUiPropSpec, string>([
  [tone, "Tone"],
  [gap, "Gap"],
]);

const choices = ({ values }: ChoiceProp) =>
  values.map((value) => JSON.stringify(value)).join(" | ");

const propType = (spec: ModUiPropSpec): string => {
  switch (spec.kind) {
    case "choice":
      return SHARED_CHOICES.get(spec) ?? choices(spec);
    case "event":
      return spec.value === "none"
        ? "() => void"
        : spec.value === "text"
          ? "(value: string) => void"
          : "(checked: boolean) => void";
    case "text":
      return "string";
    case "flag":
      return "boolean";
    case "options":
      return "Option[]";
    case "image":
    case "link":
      return "string";
    case "icon":
      return "Icon";
    case "number":
      return "number";
  }
};

/** The element reference in the authoring guide. */
export function describeModUiElements(): string {
  const elements = (Object.entries(MOD_UI_ELEMENTS) as [ModUiElementName, ModUiElementSpec][]).map(
    ([name, { doc, props }]) =>
      [
        `- \`${name}\`: ${doc}`,
        ...Object.entries(props).map(
          ([prop, spec]) =>
            `  - \`${prop}${spec.required ? "" : "?"}: ${propType(spec)}\`${spec.doc ? ` ${spec.doc}` : ""}`,
        ),
      ].join("\n"),
  );
  return [...elements, "", `\`Tone\` is ${choices(tone)}. \`Gap\` is ${choices(gap)}.`].join("\n");
}
