import { Menu, nativeImage, type MenuItemConstructorOptions, type NativeImage } from "electron";
import { getMainIntl } from "../i18n/main-intl";

/** A menu glyph from the system symbol set on macOS, tinted with the menu's text. */
function symbol(name: string): NativeImage | undefined {
  if (process.platform !== "darwin") return undefined;
  // The symbol arrives rasterized at twice its point size but labelled 1x; mark it as the 2x
  // representation so it sits at menu-text size and stays sharp.
  const raster = nativeImage.createFromNamedImage(name, { pointSize: 13 });
  if (raster.isEmpty()) return undefined;
  const image = nativeImage.createEmpty();
  image.addRepresentation({ scaleFactor: 2, buffer: raster.toPNG() });
  image.setTemplateImage(true);
  return image;
}

/**
 * Mini's own menu, offered when its dock is right-clicked: Nodex's Settings, and the switch that
 * shows Mini over other apps or hides it until its shortcut asks for it, as the account menu does.
 */
export function buildMiniMenu({
  shown,
  openSettings,
  setShown,
}: {
  readonly shown: boolean;
  readonly openSettings: () => void;
  readonly setShown: (shown: boolean) => void;
}): Menu {
  const intl = getMainIntl();
  const items: MenuItemConstructorOptions[] = [
    {
      label: intl.formatMessage({ id: "main.mini.menu.settings", defaultMessage: "Settings" }),
      icon: symbol("gearshape"),
      click: openSettings,
    },
    {
      label: shown
        ? intl.formatMessage({ id: "main.mini.menu.hide", defaultMessage: "Hide Mini" })
        : intl.formatMessage({ id: "main.mini.menu.show", defaultMessage: "Show Mini" }),
      icon: symbol(shown ? "eye.slash" : "eye"),
      click: () => setShown(!shown),
    },
  ];
  return Menu.buildFromTemplate(items);
}
