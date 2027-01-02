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

/** What a command was run for, as far as its manifest asks. */
export interface ModCommandContextInput {
  readonly page?: ModPageContext;
  readonly chat?: { readonly sessionId: string };
  readonly project?: { readonly projectId: string };
}
