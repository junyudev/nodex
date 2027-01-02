import { Fragment } from "react";
import { FormattedMessage } from "@/lib/i18n";
import type { PageSearchTextPart, PictureSearchCoverage } from "@/lib/types";
import { ImageIcon } from "./icons";

/** Whether this part starts a run of words recognized in a picture. */
export const startsPictureText = (
  parts: readonly { readonly picture?: boolean }[],
  index: number,
): boolean => parts[index]?.picture === true && parts[index - 1]?.picture !== true;

/** Says that the words after it were recognized in a picture, so nobody reads them as written. */
export function PictureTextLabel() {
  return (
    <span className="me-1 inline-flex items-center gap-1 align-bottom text-token-description-foreground">
      <ImageIcon aria-hidden className="size-3 shrink-0" />
      <FormattedMessage id="shared.searchMatchText.inPicture" defaultMessage="In a picture" />
      <span aria-hidden>·</span>
    </span>
  );
}

/** Matched text gains weight and full contrast; the rest keeps its line's colour. */
export function MatchText({ parts }: { readonly parts: readonly PageSearchTextPart[] }) {
  let offset = 0;
  return parts.map(({ text, highlighted }, index) => {
    const start = offset;
    offset += text.length;
    return (
      <Fragment key={start}>
        {startsPictureText(parts, index) ? <PictureTextLabel /> : null}
        {highlighted ? <span className="font-medium text-token-text-primary">{text}</span> : text}
      </Fragment>
    );
  });
}

/** What a search could not look at, in the words of the person who searched. */
export function PictureCoverageMessage({
  coverage: { state, waiting },
}: {
  readonly coverage: PictureSearchCoverage;
}) {
  if (state === "indexing")
    return (
      <FormattedMessage
        id="shared.searchMatchText.picturesIndexing"
        defaultMessage="Still reading the words in {count, plural, one {# picture} other {# pictures}}. Some matches may not appear yet."
        values={{ count: waiting }}
      />
    );
  if (state === "partial")
    return (
      <FormattedMessage
        id="shared.searchMatchText.picturesPartial"
        defaultMessage="{count, plural, one {# picture couldn’t be read, so its words weren’t searched.} other {# pictures couldn’t be read, so their words weren’t searched.}}"
        values={{ count: waiting }}
      />
    );
  if (state === "unavailable")
    return (
      <FormattedMessage
        id="shared.searchMatchText.picturesUnavailable"
        defaultMessage="Words in {count, plural, one {# picture} other {# pictures}} weren’t searched. This computer can’t read pictures."
        values={{ count: waiting }}
      />
    );
  return null;
}
