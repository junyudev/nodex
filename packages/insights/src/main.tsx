import geistSans from "@nodex/insights-cards/fonts/geist-sans.woff2";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import type { InsightsHost } from "./host";
import { connectNodexHost } from "./hosts/nodex";
import { pageHost, readPageData } from "./hosts/page";
import { setLocale } from "./i18n";
import { THEME_KEY } from "./ui/share-cards";
import { InsightsApp } from "./ui/app";

async function start(): Promise<{ readonly host: InsightsHost; readonly name: string | null }> {
  const page = readPageData();
  // A page that carries its data stands alone; otherwise Nodex holds it as a Mod view.
  if (page === null && window.parent !== window)
    return { host: await connectNodexHost(), name: null };
  const host = pageHost(page);
  document.fonts.add(new FontFace("Geist", `url(${geistSans})`, { weight: "100 900" }));
  document.documentElement.dataset.theme =
    host.preferences.get(THEME_KEY) === "light" ? "light" : "dark";
  setLocale(host.preferences.get("insights.locale") ?? page?.locale ?? navigator.language);
  return { host, name: page?.name ?? null };
}

const root = createRoot(document.getElementById("root")!);
void start().then(({ host, name }) =>
  root.render(
    <StrictMode>
      <InsightsApp host={host} initialName={name} />
    </StrictMode>,
  ),
);
