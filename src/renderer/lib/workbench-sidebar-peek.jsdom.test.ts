import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { WorkbenchPrimaryDestination } from "../../shared/workbench-layout";
import {
  WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS,
  WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS,
  buildSafeTriangle,
  createWorkbenchSidebarPeekController,
  isPointInSafeTriangle,
  type WorkbenchSidebarPeekController,
} from "./workbench-sidebar-peek";

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

// Rail x0..52 routed to Home, with Home (8,52), Space (8,96) and Customize (8,140) buttons;
// peek surface x56..340, y48..812.
function mountShell() {
  document.body.innerHTML = `
    <nav data-app-navigation-rail data-workbench-sidebar-peek-zone="home">
      <button data-workbench-destination="home">Home</button>
      <button data-workbench-destination="space">Space</button>
      <button data-workbench-destination="customize">Customize</button>
      <div data-testid="rail-foot"><button data-testid="other-rail-action">Settings</button></div>
    </nav>
    <main data-testid="content"><span data-testid="content-text">Content</span></main>
    <aside data-workbench-sidebar-peek-surface><button data-testid="row">Row</button></aside>
  `;
  const home = document.querySelector<HTMLElement>('[data-workbench-destination="home"]')!;
  const space = document.querySelector<HTMLElement>('[data-workbench-destination="space"]')!;
  const surface = document.querySelector<HTMLElement>("[data-workbench-sidebar-peek-surface]")!;
  const rail = document.querySelector<HTMLElement>("[data-app-navigation-rail]")!;
  home.getBoundingClientRect = () => rect(8, 52, 36, 36);
  space.getBoundingClientRect = () => rect(8, 96, 36, 36);
  rail.getBoundingClientRect = () => rect(0, 46, 52, 774);
  surface.getBoundingClientRect = () => rect(56, 48, 284, 764);
  return {
    home,
    space,
    surface,
    rail,
    railFoot: document.querySelector<HTMLElement>('[data-testid="rail-foot"]')!,
    customize: document.querySelector<HTMLElement>('[data-workbench-destination="customize"]')!,
    row: document.querySelector<HTMLElement>('[data-testid="row"]')!,
    content: document.querySelector<HTMLElement>('[data-testid="content-text"]')!,
    otherRailAction: document.querySelector<HTMLElement>('[data-testid="other-rail-action"]')!,
  };
}

function pointer(type: string, target: Element, x: number, y: number, init: PointerEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX: x,
    clientY: y,
    relatedTarget: (init.relatedTarget as EventTarget | null) ?? null,
  });
  Object.defineProperty(event, "pointerType", { value: init.pointerType ?? "mouse" });
  Object.defineProperty(event, "buttons", { value: init.buttons ?? 0 });
  target.dispatchEvent(event);
}

describe("sidebar peek controller", () => {
  let enabled = true;
  let peek: WorkbenchPrimaryDestination | null = null;
  let controller: WorkbenchSidebarPeekController;
  let shell: ReturnType<typeof mountShell>;

  beforeEach(() => {
    vi.useFakeTimers();
    enabled = true;
    peek = null;
    shell = mountShell();
    controller = createWorkbenchSidebarPeekController({
      document,
      isEnabled: () => enabled,
      onPeekChange: (area) => {
        peek = area;
      },
    });
  });

  afterEach(() => {
    controller.dispose();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  const openHome = () => {
    pointer("pointerover", shell.home, 26, 70);
    expect(peek).toBe("home");
  };

  const leaveWindow = (x: number, y: number) => {
    pointer("pointerleave", document.documentElement, x, y);
  };

  test("opens the moment the pointer arrives and only while collapsed", () => {
    openHome();

    enabled = false;
    controller.reconcile();
    expect(peek).toBe(null);
    pointer("pointermove", shell.home, 26, 72);
    expect(peek).toBe(null);
  });

  test("a held button on its way across the rail does not open", () => {
    pointer("pointermove", shell.rail, 4, 400, { buttons: 1 });
    pointer("pointerover", shell.home, 26, 70, { buttons: 1 });
    expect(peek).toBe(null);
  });

  test("crossing the gap from the rail into the surface keeps the peek", () => {
    openHome();
    // The pointer leaves the button toward the surface and lingers in the gap
    // longer than the close grace period.
    pointer("pointerout", shell.home, 44, 70, { relatedTarget: document.body });
    pointer("pointermove", document.body, 48, 70);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS * 3);
    pointer("pointermove", document.body, 52, 71);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS * 3);
    expect(peek).toBe("home");

    pointer("pointermove", shell.row, 120, 80);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS * 2);
    expect(peek).toBe("home");
  });

  test("leaving the aimed path or stalling in the gap closes after the grace period", () => {
    openHome();
    pointer("pointerout", shell.home, 44, 70, { relatedTarget: document.body });
    // Moving back toward the content area leaves the triangle.
    pointer("pointermove", document.body, 30, 600);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS);
    expect(peek).toBe(null);

    openHome();
    pointer("pointerout", shell.home, 44, 70, { relatedTarget: document.body });
    pointer("pointermove", document.body, 48, 70);
    vi.advanceTimersByTime(
      WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS + WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS,
    );
    expect(peek).toBe(null);
  });

  test("leaving the surface closes after the grace period unless the pointer returns", () => {
    openHome();
    pointer("pointermove", shell.row, 120, 80);
    pointer("pointermove", shell.content, 600, 80);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS - 1);
    pointer("pointermove", shell.row, 300, 80);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS * 2);
    expect(peek).toBe("home");

    pointer("pointermove", shell.content, 600, 80);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS);
    expect(peek).toBe(null);
  });

  test("an open sidebar menu keeps the peek through pointer exits", () => {
    openHome();
    pointer("pointermove", shell.row, 120, 80);
    controller.setMenuOpen(true);
    pointer("pointermove", shell.content, 600, 300);
    document.documentElement.dispatchEvent(new MouseEvent("pointerleave"));
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS * 3);
    expect(peek).toBe("home");

    controller.setMenuOpen(false);
    pointer("pointermove", shell.content, 640, 320);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS);
    expect(peek).toBe(null);
  });

  test("switches destinations immediately once a peek is showing", () => {
    openHome();
    pointer("pointerover", shell.space, 26, 114);
    expect(peek).toBe("space");
    pointer("pointerover", shell.customize, 26, 158);
    expect(peek).toBe("customize");
  });

  test("empty rail peeks the routed destination and keeps an open peek without switching it", () => {
    pointer("pointermove", shell.rail, 50, 500);
    expect(peek).toBe("home");
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS * 2);
    expect(peek).toBe("home");

    pointer("pointerover", shell.space, 26, 114);
    pointer("pointermove", shell.rail, 4, 114);
    pointer("pointermove", shell.rail, 4, 500);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS * 2);
    expect(peek).toBe("space");

    pointer("pointermove", shell.content, 600, 500);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS);
    expect(peek).toBe(null);
  });

  test("other rail controls neither open nor close a peek until one is pressed", () => {
    pointer("pointerover", shell.otherRailAction, 26, 700);
    expect(peek).toBe(null);

    pointer("pointermove", shell.railFoot, 4, 690);
    expect(peek).toBe("home");
    pointer("pointerover", shell.otherRailAction, 26, 700);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS * 2);
    expect(peek).toBe("home");

    pointer("pointerdown", shell.otherRailAction, 26, 700, { buttons: 1 });
    expect(peek).toBe(null);
    // What the control opened keeps the room until the pointer comes back to the rail.
    pointer("pointermove", shell.railFoot, 4, 690);
    expect(peek).toBe(null);
    pointer("pointermove", shell.content, 600, 500);
    pointer("pointermove", shell.rail, 4, 500);
    expect(peek).toBe("home");
  });

  test("overshooting the rail through the window's edge peeks until the pointer returns or focus leaves", () => {
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const settle = () => vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS * 2);

    // The last move inside the window was still over content.
    pointer("pointermove", shell.content, 240, 400);
    leaveWindow(-60, 410);
    settle();
    expect(peek).toBe("home");
    pointer("pointermove", shell.content, 600, 400);
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS);
    expect(peek).toBe(null);

    // An open peek stays what it is, and the window losing focus lets it go.
    pointer("pointerover", shell.space, 26, 114);
    leaveWindow(-10, 114);
    settle();
    expect(peek).toBe("space");
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS);
    expect(peek).toBe(null);

    // Leaving through another edge, or from a window in the background, is just leaving.
    pointer("pointermove", shell.content, 600, 400);
    leaveWindow(30, 900);
    expect(peek).toBe(null);
    focused.mockReturnValue(false);
    leaveWindow(-60, 410);
    expect(peek).toBe(null);
    focused.mockRestore();
  });

  test("Escape and explicit closes hold until the pointer leaves the rail or reaches a destination", () => {
    openHome();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(peek).toBe(null);
    pointer("pointermove", shell.home, 26, 72);
    pointer("pointermove", shell.rail, 26, 400);
    expect(peek).toBe(null);
    pointer("pointermove", shell.content, 600, 400);
    pointer("pointermove", shell.rail, 26, 400);
    expect(peek).toBe("home");

    // Hiding the sidebar with the pointer on the rail leaves the peek closed until Space.
    controller.close();
    pointer("pointermove", shell.rail, 30, 404);
    expect(peek).toBe(null);
    pointer("pointerover", shell.space, 26, 114);
    expect(peek).toBe("space");
  });

  test("safe triangle covers the path to the surface's near edge", () => {
    const triangle = buildSafeTriangle({ x: 44, y: 70 }, rect(56, 48, 284, 764));
    if (!triangle) throw new Error("Expected a triangle");
    expect(isPointInSafeTriangle({ x: 50, y: 70 }, triangle)).toBe(true);
    expect(isPointInSafeTriangle({ x: 55, y: 600 }, triangle)).toBe(true);
    expect(isPointInSafeTriangle({ x: 30, y: 70 }, triangle)).toBe(false);
    expect(isPointInSafeTriangle({ x: 50, y: 700 }, triangle)).toBe(false);
    expect(buildSafeTriangle({ x: 44, y: 70 }, rect(56, 48, 0, 0))).toBe(null);
  });
});
