import { defineMod } from "@nodex/mod";

/** Letters from outside the Latin scripts. Without one, there is nothing to translate. */
const FOREIGN = /(?!\p{Script=Latin})\p{L}/u;

export default defineMod({
  message: {
    async rewrite({ text }, { write }) {
      if (!FOREIGN.test(text)) return;
      return {
        text: await write(
          `Translate this message to a coding agent into English. Keep code, file names, commands, links and everything in [brackets](…) exactly as they are, and answer with the translation only.\n\n${text}`,
        ),
      };
    },
  },
});
