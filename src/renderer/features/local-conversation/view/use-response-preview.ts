import { useEffect, type RefObject, useState } from "react";
import {
  readResponsePreview,
  saveResponsePreview,
} from "../../../lib/inline-visualization/response-preview";
import type { InlineVisualizationRuntime } from "../../../lib/inline-visualization/inline-visualization-runtime";

export function useResponsePreview(
  key: string | undefined,
  runtime: InlineVisualizationRuntime | null,
  visible: boolean,
  height: number,
  refreshRef: RefObject<() => void>,
) {
  const [preview, setPreview] = useState<{ key: string; url: string; height: number } | null>(null);
  useEffect(() => {
    if (!key || visible) return;
    let cancelled = false;
    let url: string | undefined;
    void readResponsePreview(key)
      .then((value) => {
        if (!value || cancelled) return;
        url = URL.createObjectURL(value.image);
        setPreview({ key, url, height: value.height });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
      setPreview(null);
    };
  }, [key, visible]);
  useEffect(() => {
    if (!key || !visible || !runtime || height <= 0) return;
    let timer: ReturnType<typeof setTimeout>;
    const capture = { generation: 0 };
    const schedule = () => {
      clearTimeout(timer);
      const current = ++capture.generation;
      timer = setTimeout(() => {
        void runtime
          .captureImage()
          .then((bytes) => {
            if (current !== capture.generation || !bytes.length || bytes.length > 4_000_000) return;
            return saveResponsePreview({
              key,
              image: new Blob([new Uint8Array(bytes)], { type: "image/png" }),
              height,
              savedAt: Date.now(),
            });
          })
          .catch(() => undefined);
      }, 400);
    };
    refreshRef.current = schedule;
    schedule();
    return () => {
      capture.generation++;
      clearTimeout(timer);
      refreshRef.current = () => undefined;
    };
  }, [key, visible, runtime, height, refreshRef]);
  return preview?.key === key ? preview : null;
}
