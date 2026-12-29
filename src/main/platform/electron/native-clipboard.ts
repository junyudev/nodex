/** A bounded, materialized observation. Generation never crosses the renderer bridge. */
export interface NativeClipboardSnapshot {
  readonly generation: number;
  readonly text?: string;
  readonly html?: string;
  readonly markdown?: string;
  readonly structuralDescriptor?: string;
  readonly fileUrls: readonly string[];
}

export interface NativeClipboardBridge {
  readonly read: () => NativeClipboardSnapshot;
  /** Enhances existing formats without declaring a new clipboard owner or replacing other data. */
  readonly update: (
    generation: number,
    text: string,
    html?: string,
  ) => "written" | "superseded" | "write_failed" | "readback_mismatch";
}

export interface NativeMiniPanelBridge {
  /** Keeps clicks on the panel from activating Nodex; false when macOS offers no such switch. */
  readonly configureMiniPanel: (handle: Buffer) => boolean;
  readonly isPrimaryMouseDown: () => boolean;
  readonly makeMiniPanelKey: (handle: Buffer) => boolean;
  readonly orderMiniPanelOut: (handle: Buffer) => void;
  /** Gives the keyboard back while the panel stays on screen; false if it still holds it. */
  readonly releaseMiniPanelKey: (handle: Buffer) => boolean;
}
