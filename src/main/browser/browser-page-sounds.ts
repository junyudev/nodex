import * as Effect from "effect/Effect";

/** Long enough to span the gaps in speech, music or a repeated alert. */
const QUIET_BEFORE_END = "2 seconds";

/**
 * The pages that are making sound. Chromium reports every gap between two sounds as silence, so a
 * page that falls quiet stays here for a moment and `ended` runs only once the quiet lasts.
 */
export class BrowserPageSounds {
  /** Each sounding page with the silence that may end it, or null while it is heard. */
  private readonly silences = new Map<string, symbol | null>();

  constructor(
    private readonly fork: (effect: Effect.Effect<void>) => void,
    private readonly ended: (key: string) => void,
  ) {}

  has(key: string): boolean {
    return this.silences.has(key);
  }

  observe(key: string, audible: boolean): void {
    if (audible) {
      this.silences.set(key, null);
      return;
    }
    if (!this.silences.has(key)) return;
    const silence = Symbol("silence");
    this.silences.set(key, silence);
    this.fork(
      Effect.sleep(QUIET_BEFORE_END).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (this.silences.get(key) !== silence) return;
            this.silences.delete(key);
            this.ended(key);
          }),
        ),
      ),
    );
  }

  /** The page that sounded is gone, so nothing is left to wait for. */
  forget(key: string): void {
    this.silences.delete(key);
  }
}
