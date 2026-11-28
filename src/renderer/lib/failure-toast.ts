import { toast, type ToastAction } from "@/components/ui/toast";
import { readableIpcError } from "./ipc-error-message";

/**
 * Tells the user that something they did did not complete. The title says what failed in
 * product words; the description carries the reason the failing layer gave, when it gave one
 * that adds to the title. A stable `id` replaces the earlier toast for the same failure instead
 * of stacking another. An `action` leads back to where the failure can be dealt with.
 */
export function toastFailure(
  title: string,
  cause?: unknown,
  options?: { readonly id?: string; readonly action?: ToastAction },
): void {
  const reason = cause === undefined ? "" : readableIpcError(cause);
  toast.danger(title, {
    ...(reason && reason !== title ? { description: reason } : {}),
    ...(options?.id ? { id: options.id } : {}),
    ...(options?.action ? { action: options.action } : {}),
  });
}
