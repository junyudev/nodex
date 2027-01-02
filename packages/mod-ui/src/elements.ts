import type { ComponentType, ReactNode } from "react";
import {
  MOD_UI_ELEMENTS,
  type ModUiAuthorProps,
  type ModUiElementName,
} from "../../../src/shared/mods/ui/elements";

type Children<Name extends ModUiElementName> =
  (typeof MOD_UI_ELEMENTS)[Name]["content"] extends "none"
    ? unknown
    : { readonly children?: ReactNode };

type ModUiComponents = {
  readonly [Name in ModUiElementName]: ComponentType<ModUiAuthorProps<Name> & Children<Name>>;
};

/** An element is its own name: the runtime's renderer takes it where a browser takes "div". */
export const elements = Object.fromEntries(
  Object.keys(MOD_UI_ELEMENTS).map((name) => [name, name]),
) as unknown as ModUiComponents;
