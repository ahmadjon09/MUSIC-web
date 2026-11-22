import { takeOpener } from './focus';
import { t } from '../lib/i18n';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from '../ui/Button';
import { lockScroll, useDragDismiss, useFocusTrap, useIsWide, useKeyboardInset } from '../ui/hooks';
import { cn } from '../lib/cn';

export type Presentation = 'sheet' | 'dialog' | 'fullscreen' | 'overlay';

export interface ModalRouteProps {
  focusToken?: string;
  /** Spoken name of the dialog for screen readers. */
  label: string;
  presentation: Presentation;
  size?: 'auto' | 'tall';
  /** Position in the stack, bottom = 0: decides what covers what. */
  depth: number;
  /** The one modal that owns focus, Escape and the scrim. */
  isTop: boolean;
  /** Another modal is open above this one. */
  covered: boolean;
  /** Leaving: playing its exit animation, no longer interactive. */
  closing: boolean;
  /** Tapping the scrim closes it. Off only for flows that must not be dismissed by accident. */
  dismissible?: boolean;
  onClose: () => void;
  children: ReactNode;
}

/**
 * The one component every overlay in the app is built from, so they all behave
 * identically: the same enter and exit, the same scrim, the same focus handling.
 *
 *  - Rendered in a portal, with the app shell made `inert` behind it (see ModalHost),
 *    so neither focus nor a screen reader can wander onto the page underneath.
 *  - Focus moves in on open, Tab stays inside, and focus returns to the control that
 *    opened it on close.
 *  - Scroll is locked while any modal is open.
 *  - Escape and a tap on the scrim close it, and so does a swipe down on a phone;
 *    all three go through `onClose`, which walks browser history back one entry.
 *  - The on-screen keyboard lifts it instead of covering its inputs.
 */
export function ModalRoute({ focusToken, label, presentation, size = 'auto', depth, isTop, covered, closing, dismissible = true, onClose, children }: ModalRouteProps) {
  const [opener] = useState(() => focusToken ? takeOpener(focusToken) : undefined);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const wide = useIsWide();
  const keyboard = useKeyboardInset(presentation !== 'fullscreen');

  // Locked while open; released the moment it starts to leave, so the page is scrollable
  // again at once instead of after the exit animation.
  useEffect(() => {
    if (closing) return;
    return lockScroll();
  }, [closing]);
  useFocusTrap(panel, isTop && !closing, opener);
  useDragDismiss(panel, root, {
    enabled: dismissible && isTop && !closing && ((presentation === 'sheet' && !wide) || presentation === 'fullscreen'),
    onDismiss: onClose,
  });

  useEffect(() => {
    if (!isTop || closing || !dismissible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isTop, closing, dismissible, onClose]);

  const style = { zIndex: 100 + depth * 2, '--kb': `${keyboard}px` } as CSSProperties;

  return createPortal(
    <div
      ref={root}
      className="modal"
      data-presentation={presentation}
      data-size={size}
      data-state={closing ? 'closing' : 'open'}
      style={style}
      inert={covered || closing ? true : undefined}
    >
      <div className="modal-scrim" aria-hidden onClick={dismissible && isTop && !closing ? onClose : undefined} />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className="modal-panel">
        {presentation === 'sheet' && <div className="grabber" data-drag-handle aria-hidden />}
        {children}
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ shared pieces */

export function ModalHeader({ title, onClose, leading, trailing, drag = false, className }: {
  title: string;
  onClose: () => void;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Make the header a swipe-down handle (full-screen views have no grabber). */
  drag?: boolean;
  className?: string;
}) {
  return (
    <header
      data-drag-handle={drag || undefined}
      className={cn('flex min-h-14 flex-none items-center gap-1 px-2 pt-[var(--sat)] pl-[calc(0.5rem+var(--sal))] pr-[calc(0.5rem+var(--sar))]', drag && 'touch-none', className)}
      style={drag ? { touchAction: 'none' } : undefined}
    >
      {leading}
      <h2 className="min-w-0 flex-1 truncate px-2 text-[17px] font-semibold">{title}</h2>
      {trailing}
      <IconButton label={t("Close")} onClick={onClose} data-autofocus={undefined}>
        <X size={22} aria-hidden />
      </IconButton>
    </header>
  );
}

/** The scrolling area of a modal. */
export function ModalBody({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-scroll className={cn('scroller min-h-0 flex-1 px-4 pb-4', className)}>
      {children}
    </div>
  );
}
