/** Where a local Agent instance reads files according to its Agent definition. */
export interface AgentInstanceHome {
  readonly agent: string;
  readonly instanceId: string;
  readonly home: string | null;
  /** The home folder the Agent process sees as `~`. */
  readonly userHome: string;
  /** A home the instance shares files with, such as the CLI home of an account overlay. */
  readonly sharedHome?: string;
  readonly linkSharedFile?: () => void;
  readonly projectFiles?: boolean;
  readonly compatibility: { readonly instructions: boolean; readonly skills: boolean };
  /** An API-key or managed model connection. */
  readonly connection?: true;
}
