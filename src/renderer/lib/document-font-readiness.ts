// Chromium owns the readiness Promise. While it is pending, its one reaction
// holds only a set of live measurements.
const fontMeasurements = new WeakMap<Promise<FontFaceSet>, Set<() => void>>();

function scheduleFontMeasurements(ready: Promise<FontFaceSet>, measurements: Set<() => void>) {
  void ready.then(() => {
    fontMeasurements.delete(ready);
    for (const measure of measurements) {
      queueMicrotask(() => {
        if (measurements.delete(measure)) measure();
      });
    }
  });
}

export function subscribeDocumentFontsReady(measure: () => void): (() => void) | undefined {
  const ready = document.fonts?.ready;
  if (!ready) return undefined;
  let measurements = fontMeasurements.get(ready);
  if (!measurements) {
    measurements = new Set();
    fontMeasurements.set(ready, measurements);
    scheduleFontMeasurements(ready, measurements);
  }
  const listener = () => measure();
  measurements.add(listener);
  return () => {
    measurements.delete(listener);
  };
}
