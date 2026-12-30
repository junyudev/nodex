type Presser = "person" | "agent";

interface Press {
  readonly by: Presser;
  readonly at: number;
  openedTab: boolean;
}

/** Chromium's own measure: this long after a press a page may do what it may not do unasked. */
const PRESS_LASTS_MS = 5_000;

const isFresh = ({ at }: Press): boolean => performance.now() - at <= PRESS_LASTS_MS;

/**
 * Who last pressed or typed something in each page. Electron keeps to itself what Chromium knows
 * of that, so the input on its way to a page is what tells.
 */
export class BrowserPagePresses {
  /** The last press of each who made one, the latest first. */
  private readonly pages = new Map<number, readonly Press[]>();

  note(page: number, by: Presser): void {
    const others = (this.pages.get(page) ?? []).filter((press) => press.by !== by);
    this.pages.set(page, [{ by, at: performance.now(), openedTab: false }, ...others]);
  }

  /** Whether its person has just pressed or typed something in a page. */
  isPersonActive(page: number): boolean {
    return this.pages.get(page)?.some((press) => press.by === "person" && isFresh(press)) ?? false;
  }

  /** Who asked for the tab that a page opens. Each press opens one; null means nobody asked. */
  openTab(page: number): Presser | null {
    const press = this.pages.get(page)?.find((one) => !one.openedTab && isFresh(one));
    if (!press) return null;
    press.openedTab = true;
    return press.by;
  }

  forget(page: number): void {
    this.pages.delete(page);
  }
}
