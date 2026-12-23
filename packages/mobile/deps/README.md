# Native dependency builds

`react-native-enriched-markdown-1.2.0.tgz` is a build of
[react-native-enriched-markdown](https://github.com/software-mansion-labs/react-native-enriched-markdown)
with bounded memory while text streams, native link and clipboard behavior, Android image alignment,
and complete rounded table borders on iOS. Nodex Mobile uses it to render Markdown with real text
selection.

[`patches/react-native-enriched-markdown@1.2.0-t3.16.patch`](../../../patches/react-native-enriched-markdown@1.2.0-t3.16.patch)
holds what Nodex changes on top of that build, for both platforms alike:

- Inline code sits in a rounded box on every line it wraps to. The box takes real room in the line,
  scales with the text around it, and may hang 8 points past the text column, which is what
  `CODE_BLEED` in `Markdown.tsx` leaves for it. Selecting and copying never see that room.
- A heading's top margin replaces the margin above it instead of adding to it.
- List markers line up with the first line of their item, whatever the item starts with.
- iOS sets full-width punctuation at its full width, so a line after one starts at the margin.
- An Android link keeps the bold, italic or code its text has.

The app renders with `flavor="github"`. In the other flavor, quote and highlight backgrounds still
draw over the code box.

To change it, run `pnpm patch react-native-enriched-markdown@1.2.0-t3.16`, edit the folder it names,
then commit it with `pnpm patch-commit`. Rebuild the native apps to see the result.

Its install script fetches the pinned native grammars and math renderer. `pnpm-workspace.yaml` allows
that script by this file's path, so renaming the file means updating that entry too.

Its Android consumer rules keep `MathContainerView` under the wrong package, so minified builds drop
block math without an error. `app.config.ts` keeps the class until this build fixes the rule. Debug
builds do not shrink, so check block math in a Release build whenever this file changes.
