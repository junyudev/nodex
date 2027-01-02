/** What a view receives when it opens, from the place it opens in. */
export interface ModPageContext {
  readonly id: string;
  readonly title: string;
  readonly markdown: string;
}

export type PluginAppLaunchInput = {
  readonly page?: ModPageContext;
  readonly file?: { readonly name: string; readonly resourceUri: string };
};
