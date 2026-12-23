/**
 * A draft's text as it is sent: without the blank space around it. An opening indent stays when
 * Markdown reads it as code.
 */
export const draftText = (text: string): string => {
  const written = text.trimEnd().replace(/^(?:[^\S\n]*\n)+/u, "");
  return /^(?: {4}| {0,3}\t)/u.test(written) ? written : written.trimStart();
};
