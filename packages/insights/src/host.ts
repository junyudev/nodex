import type { InsightsData, UsageHistory } from "./data";
import type { InsightsSpan } from "./model";

export type InsightsOrigin = "all" | "nodex";
export type HistoryAccess = UsageHistory["access"];

export interface InsightsSnapshot {
  /** `null` when the source needs no permission, as with nodex-card. */
  readonly access: HistoryAccess | null;
  /** How far reading history has come, when the source reads it in the background. */
  readonly scan: UsageHistory["scan"] | null;
  readonly data: InsightsData;
  /** Wall-clock time of the read, which also says what day it is. */
  readMs: number;
}

export interface InsightsPreferences {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

/**
 * Where Insights runs. Inside Nodex the page is a Mod view and asks Nodex for everything; on its
 * own, as nodex-card serves it, it carries its data and uses the browser.
 */
export interface InsightsHost {
  readonly kind: "nodex" | "page";
  readonly timeZone: string;
  /** A span the page opens on instead of a rolling period. */
  readonly span: InsightsSpan | null;
  readonly initialShowCost?: boolean;
  /** Whether the person can count only work Nodex ran. */
  readonly origins: boolean;
  load(origin: InsightsOrigin): Promise<InsightsSnapshot>;
  /** Nodex asks the person before anything changes; resolves to what they chose. */
  setAccess(granted: boolean): Promise<HistoryAccess>;
  copyImage(pngDataUrl: string): Promise<void>;
  saveImage(pngDataUrl: string, fileName: string): Promise<"saved" | "cancelled">;
  openLink(url: string): Promise<void>;
  readonly preferences: InsightsPreferences;
}

/** Storage the page may lose; a preference is a convenience. */
export const localPreferences: InsightsPreferences = {
  get(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch {
      // Not remembering is fine.
    }
  },
};
