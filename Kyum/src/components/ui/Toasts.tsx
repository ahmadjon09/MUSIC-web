"use client";

import { useUi } from "@/stores/ui";

/** Bottom-center notices: one line, auto-dismiss, screen-reader announced. */
export function Toasts() {
  const toasts = useUi((state) => state.toasts);
  const dismiss = useUi((state) => state.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-28 z-50 flex flex-col items-center gap-2 px-4" aria-live="polite">
      {toasts.map((toast) => (
        <button
          key={toast.id}
          type="button"
          onClick={() => dismiss(toast.id)}
          className="pointer-events-auto max-w-sm rounded-full border border-line bg-elevated px-4 py-2 text-sm font-medium shadow-card page-enter"
        >
          {toast.message}
        </button>
      ))}
    </div>
  );
}
