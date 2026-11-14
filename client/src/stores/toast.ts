import { create } from 'zustand';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
  action?: { label: string; run: () => void };
  /** Milliseconds on screen. */
  duration: number;
}

interface ToastState {
  toasts: Toast[];
  push: (text: string, options?: Partial<Pick<Toast, 'kind' | 'action' | 'duration'>>) => number;
  dismiss: (id: number) => void;
}

let next = 1;
const MAX_VISIBLE = 3;

export const useToasts = create<ToastState>()((set) => ({
  toasts: [],
  push: (text, options = {}) => {
    const id = next++;
    const toast: Toast = { id, text, kind: options.kind ?? 'info', action: options.action, duration: options.duration ?? (options.action ? 6000 : 3600) };
    set((state) => ({ toasts: [...state.toasts, toast].slice(-MAX_VISIBLE) }));
    return id;
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
}));

/** `toast.success('Saved')` from anywhere, no hook needed. */
export const toast = {
  info: (text: string, options?: Parameters<ToastState['push']>[1]) => useToasts.getState().push(text, { ...options, kind: 'info' }),
  success: (text: string, options?: Parameters<ToastState['push']>[1]) => useToasts.getState().push(text, { ...options, kind: 'success' }),
  error: (text: string, options?: Parameters<ToastState['push']>[1]) => useToasts.getState().push(text, { ...options, kind: 'error' }),
};
