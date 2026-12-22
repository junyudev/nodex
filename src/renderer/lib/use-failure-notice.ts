import { useCallback, useLayoutEffect, useRef } from "react";
import { toast } from "@/components/ui/toast";

/**
 * Tells the person that something they did was refused, wherever they are by
 * then. `showHere` says it on the surface they did it on, while that surface
 * still shows `subject`. Once it has closed or moved on, a toast says it.
 */
export const useFailureNotice = (
  subject: string | null,
): ((message: string, showHere: () => void) => void) => {
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    shown.current = subject;
    return () => {
      shown.current = null;
    };
  }, [subject]);
  return useCallback(
    (message, showHere) => {
      if (subject !== null && shown.current === subject) showHere();
      else toast.danger(message);
    },
    [subject],
  );
};
