/**
 * The right-hand drawer used by the queue and the lyric sheet.
 *
 * Why it exists: these panels used to be `fixed inset-y-0 z-50`, which put them
 * on top of the player bar (z-40) — the transport controls became unreachable
 * the moment you opened the queue. They are now bounded by the shell geometry:
 * they start below the mobile header, end above the tab bar and the player, and
 * dim the page behind them. Escape, the scrim and the header button all close.
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../islands/Icon';

interface Props {
  label: string;
  elevated?: boolean;
  onClose: () => void;
  header: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Ref + handler for the scrolling body (lyrics uses both). */
  contentRef?: React.RefObject<HTMLDivElement | null>;
  onContentScroll?: () => void;
  /** Tailwind max-width class for the sheet. */
  widthClass?: string;
}

export function SidePanel({
  label,
  elevated = false,
  onClose,
  header,
  children,
  footer,
  contentRef,
  onContentScroll,
  widthClass = 'sm:max-w-[400px]',
}: Props) {
  const [mounted, setMounted] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!mounted) return;
    restoreFocus.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();

    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      restoreFocus.current?.focus?.();
    };
  }, [mounted, onClose]);

  if (!mounted) return null;

  return createPortal(
    <>
      <div
        className="animate-fade-in fixed inset-x-0 top-[var(--topbar-h)] bottom-[calc(var(--player-h)+var(--tab-h))] z-[var(--z-scrim)] bg-black/45"
        style={elevated ? { zIndex: 'calc(var(--z-fullplayer) + 1)' } : undefined}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        ref={panelRef}
        style={elevated ? { zIndex: 'calc(var(--z-fullplayer) + 2)' } : undefined}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`animate-slide-right fixed right-0 top-[var(--topbar-h)] bottom-[calc(var(--player-h)+var(--tab-h))] z-[var(--z-drawer)] flex w-full flex-col overflow-hidden border-l border-line bg-surface-1 shadow-[-24px_0_60px_-30px_rgba(0,0,0,.9)] outline-none ${widthClass}`}
      >
        {header}
        <div
          ref={contentRef}
          onScroll={onContentScroll}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          {children}
        </div>
        {footer}
      </aside>
    </>,
    document.body,
  );
}

/** Small, consistent close button for panel headers. */
export function PanelClose({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="icon-btn -mr-1 h-8 w-8 shrink-0"
    >
      <Icon name="close" size={16} />
    </button>
  );
}
