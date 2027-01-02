/** What a Mod keeps on this computer: JSON values by key. */
export type ModStoredValues = Readonly<Record<string, unknown>>;

export interface ModStoredState {
  readonly values: ModStoredValues;
  /** The last change these values include. Every later change has a greater number. */
  readonly revision: number;
}

export interface ModStoredChange {
  readonly key: string;
  /** Absent when the key was removed. */
  readonly value?: unknown;
  readonly revision: number;
}
