import { EMPTY_INSIGHTS_DATA, type InsightsData } from "../data";
import type { InsightsHost } from "../host";
import { localPreferences } from "../host";
import type { InsightsSpan } from "../model";

/** What a standalone page carries, such as the one nodex-card serves. */
export interface InsightsPageData {
  readonly data: InsightsData;
  readonly span: InsightsSpan | null;
  readonly timeZone: string;
  /** The language the page opens in, when the person chose one. */
  readonly locale: string | null;
  /** A name to start the cards with. */
  readonly name: string | null;
  /** Whether share cards show estimated cost when they open. */
  readonly showCost?: boolean;
}

export const PAGE_DATA_ELEMENT_ID = "insights-data";

export function readPageData(): InsightsPageData | null {
  const text = document.getElementById(PAGE_DATA_ELEMENT_ID)?.textContent?.trim();
  if (!text) return null;
  try {
    return JSON.parse(text) as InsightsPageData;
  } catch {
    return null;
  }
}

function pngBlob(dataUrl: string): Blob {
  // Decoding locally keeps exports working with connect-src 'none'.
  const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (c) =>
    c.charCodeAt(0),
  );
  return new Blob([bytes], { type: "image/png" });
}

/** On its own: the page carries its data and shares through the browser. */
export function pageHost(page: InsightsPageData | null): InsightsHost {
  const data = page?.data ?? EMPTY_INSIGHTS_DATA;
  return {
    kind: "page",
    timeZone: page?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    span: page?.span ?? null,
    initialShowCost: page?.showCost,
    origins: false,
    load: async () => ({ access: null, scan: null, data, readMs: Date.now() }),
    setAccess: async () => "granted",
    async copyImage(pngDataUrl) {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob(pngDataUrl) })]);
    },
    async saveImage(pngDataUrl, fileName) {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(pngBlob(pngDataUrl));
      link.download = fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 0);
      return "saved";
    },
    async openLink(url) {
      window.open(url, "_blank", "noopener,noreferrer");
    },
    preferences: localPreferences,
  };
}
