import geistMono from "@nodex/insights-cards/fonts/geist-mono.woff2";
import geistSans from "@nodex/insights-cards/fonts/geist-sans.woff2";
import {
  renderCardPng,
  renderShareCard,
  shareFileName,
  shareMessage,
  svgImageSource,
  type ShareCardKind,
  type ShareCardOptions,
  type ShareCardTheme,
} from "@nodex/insights-cards";
import { useEffect, useState } from "react";

import type { InsightsHost } from "../host";
import { defineMessage, getIntl, useIntl, type MessageDescriptor } from "../i18n";
import type { InsightsView } from "../model";
import { Segmented, Switch, toast } from "./controls";

const FONTS = { sans: geistSans, mono: geistMono };

const CARDS: readonly { readonly kind: ShareCardKind; readonly name: MessageDescriptor }[] = [
  {
    kind: "skyline",
    name: defineMessage({ id: "insights.insightsShareCards.skyline", defaultMessage: "Skyline" }),
  },
  {
    kind: "receipt",
    name: defineMessage({ id: "insights.insightsShareCards.receipt", defaultMessage: "Receipt" }),
  },
];

const NAME_KEY = "insights.card-name";
export const THEME_KEY = "insights.card-theme";
export const MAX_CARD_NAME = 32;

type ShareAction = "copy" | "save" | "post";

/**
 * Each card's PNG, drawn shortly after its picture settles, so an action has it at hand. A page
 * in a browser must write the clipboard while the click still counts.
 */
function usePreparedPng(svg: string): string | null {
  const [prepared, setPrepared] = useState<{ readonly svg: string; readonly png: string } | null>(
    null,
  );
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      void renderCardPng(svg)
        .then((png) => {
          if (current) setPrepared({ svg, png });
        })
        .catch(() => undefined);
    }, 180);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [svg]);
  return prepared?.svg === svg ? prepared.png : null;
}

async function share(
  host: InsightsHost,
  view: InsightsView,
  kind: ShareCardKind,
  png: string,
  action: ShareAction,
  summary: string,
) {
  const intl = getIntl();
  if (action === "save") {
    const status = await host.saveImage(png, shareFileName(view, kind));
    if (status === "saved" && host.kind === "nodex")
      toast(
        "success",
        intl.formatMessage({
          id: "insights.insightsShareCards.saved",
          defaultMessage: "Card saved",
        }),
      );
    return;
  }
  await host.copyImage(png);
  if (action === "copy") {
    toast(
      "success",
      intl.formatMessage({
        id: "insights.insightsShareCards.copied",
        defaultMessage: "Image copied",
      }),
    );
    return;
  }
  await host.openLink(`https://x.com/intent/post?text=${encodeURIComponent(summary)}`);
  toast(
    "info",
    intl.formatMessage({
      id: "insights.insightsShareCards.copiedForPost",
      defaultMessage: "Image copied. Paste it into your post.",
    }),
  );
}

function ShareCard({
  host,
  view,
  kind,
  name,
  summary,
  theme,
  svg,
}: {
  readonly host: InsightsHost;
  readonly view: InsightsView;
  readonly kind: ShareCardKind;
  readonly name: string;
  /** The words posted with the card, which also describe it. */
  readonly summary: string;
  readonly theme: ShareCardTheme;
  readonly svg: string;
}) {
  const intl = useIntl();
  const png = usePreparedPng(svg);
  const [busy, setBusy] = useState(false);
  const run = (action: ShareAction) => {
    setBusy(true);
    void (png === null ? renderCardPng(svg) : Promise.resolve(png))
      .then((image) => share(host, view, kind, image, action, summary))
      .catch(() =>
        toast(
          "danger",
          getIntl().formatMessage({
            id: "insights.insightsShareCards.generateFailed",
            defaultMessage: "Could not make the image",
          }),
        ),
      )
      .finally(() => setBusy(false));
  };
  const actions: readonly { readonly action: ShareAction; readonly label: string }[] = [
    {
      action: "copy",
      label: intl.formatMessage({
        id: "insights.insightsShareCards.copy",
        defaultMessage: "Copy image",
      }),
    },
    {
      action: "save",
      label: intl.formatMessage({
        id: "insights.insightsShareCards.savePng",
        defaultMessage: "Save PNG",
      }),
    },
    {
      action: "post",
      label: intl.formatMessage({
        id: "insights.insightsShareCards.post",
        defaultMessage: "Post on X",
      }),
    },
  ];
  const disabled = busy || view.tokens === 0;
  return (
    <figure aria-label={name} className="share-card" data-theme={theme}>
      {/* The page shows the exported picture itself, so what you see is what is shared. */}
      <img
        src={svgImageSource(svg)}
        alt={intl.formatMessage(
          { id: "insights.insightsShareCards.cardAlt", defaultMessage: "{name} card: {summary}" },
          { name, summary },
        )}
      />
      <div className="share-toolbar" role="group" aria-label={name}>
        {actions.map(({ action, label }) => (
          <button key={action} type="button" disabled={disabled} onClick={() => run(action)}>
            {label}
          </button>
        ))}
      </div>
    </figure>
  );
}

/** Both cards for the period on the page, each ready to copy, save or post as it stands. */
export function ShareCards({
  host,
  view,
  initialName,
}: {
  readonly host: InsightsHost;
  readonly view: InsightsView;
  readonly initialName: string | null;
}) {
  const intl = useIntl();
  const [showCost, setShowCost] = useState(host.initialShowCost ?? true);
  const [name, setName] = useState(() => host.preferences.get(NAME_KEY) ?? initialName ?? "");
  const [theme, setTheme] = useState<ShareCardTheme>(() =>
    host.preferences.get(THEME_KEY) === "light" ? "light" : "dark",
  );
  // On its own the page wears the cards' style; inside Nodex it follows Nodex.
  useEffect(() => {
    if (host.kind === "page") document.documentElement.dataset.theme = theme;
  }, [host, theme]);
  const options: Omit<ShareCardOptions, "kind"> = { showCost, name, theme };
  const summary = shareMessage(view, intl, { showCost });
  const showCostLabel = intl.formatMessage({
    id: "insights.insightsShareCards.showCost",
    defaultMessage: "Show cost",
  });
  return (
    <section
      aria-label={intl.formatMessage({
        id: "insights.insightsShareCards.label",
        defaultMessage: "Cards to share",
      })}
      className="share"
    >
      <div className="share-cards">
        {CARDS.map(({ kind, name: cardName }) => (
          <ShareCard
            key={kind}
            host={host}
            view={view}
            kind={kind}
            name={intl.formatMessage(cardName)}
            summary={summary}
            theme={theme}
            svg={renderShareCard(view, { kind, ...options }, intl, FONTS)}
          />
        ))}
      </div>
      <div className="share-controls">
        <label className="field">
          {intl.formatMessage({
            id: "insights.insightsShareCards.cardName",
            defaultMessage: "Name on card",
          })}
          <input
            type="text"
            value={name}
            maxLength={MAX_CARD_NAME}
            autoComplete="off"
            spellCheck={false}
            placeholder={intl.formatMessage({
              id: "insights.insightsShareCards.optional",
              defaultMessage: "Optional",
            })}
            onChange={(event) => {
              setName(event.target.value);
              host.preferences.set(NAME_KEY, event.target.value.trim() ? event.target.value : null);
            }}
          />
        </label>
        {view.costUsd > 0 ? (
          <span className="field">
            {showCostLabel}
            <Switch label={showCostLabel} checked={showCost} onChange={setShowCost} />
          </span>
        ) : null}
        <Segmented<ShareCardTheme>
          label={intl.formatMessage({
            id: "insights.insightsShareCards.cardStyle",
            defaultMessage: "Card style",
          })}
          value={theme}
          onChange={(next) => {
            setTheme(next);
            host.preferences.set(THEME_KEY, next === "light" ? next : null);
          }}
          options={[
            {
              value: "dark",
              label: intl.formatMessage({
                id: "insights.insightsShareCards.dark",
                defaultMessage: "Dark",
              }),
            },
            {
              value: "light",
              label: intl.formatMessage({
                id: "insights.insightsShareCards.light",
                defaultMessage: "Light",
              }),
            },
          ]}
        />
        <p className="share-note">
          {intl.formatMessage({
            id: "insights.insightsShareCards.localOnly",
            defaultMessage: "Made on this device. Nothing is uploaded unless you post it.",
          })}
        </p>
      </div>
    </section>
  );
}
