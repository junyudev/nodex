import { defineMod } from "@nodex/mod";

const API_KEY =
  /\b(?:sk-[\w-]{16,}|gh[opsu]_\w{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10,})/g;
const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

export default defineMod({
  message: {
    guard(part, { stored, language }) {
      if (PRIVATE_KEY.test(part.text))
        part.stop(
          language.startsWith("zh") ? "里面有一个私钥文件。" : "There is a private key file in it.",
        );
      part.hide(API_KEY, "API key");
      if (stored.get<boolean>("emails") ?? true) part.hide(EMAIL, "email");
      // The view keeps these, and the next message already goes by them.
      for (const word of stored.get<string[]>("words") ?? []) part.hide(word, "private word");
    },
  },
});
