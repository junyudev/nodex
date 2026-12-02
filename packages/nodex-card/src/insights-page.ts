import { PAGE_DATA_ELEMENT_ID, type InsightsPageData } from "@nodex/insights/page";

const openingTag = `<script id="${PAGE_DATA_ELEMENT_ID}" type="application/json">`;
const dataSlot = `${openingTag}</script>`;

export function embedInsightsData(template: string, page: InsightsPageData): string {
  if (!template.includes(dataSlot)) throw new Error("Missing Insights data script");
  // Escape "<" because script contents are raw text in HTML.
  const json = JSON.stringify(page).replaceAll("<", "\\u003c");
  return template.replace(dataSlot, () => `${openingTag}${json}</script>`);
}
