import { Smartphone } from 'lucide-react';
import { useRef } from 'react';
import { useFocusTrap, useMediaQuery } from '../ui/hooks';

/** Browsers generally cannot lock orientation; ask phone users to turn back instead. */
export const PHONE_LANDSCAPE = '(orientation: landscape) and (max-height: 500px) and (pointer: coarse)';
export function PortraitNotice() {
  const landscape = useMediaQuery(PHONE_LANDSCAPE);
  const panel = useRef<HTMLDivElement>(null);
  useFocusTrap(panel, landscape);
  if (!landscape) return null;
  return (
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="portrait-title" tabIndex={-1} className="fixed inset-0 z-[200] grid place-items-center bg-bg px-6 text-center text-ink-0">
      <div>
        <Smartphone size={40} className="mx-auto mb-3 text-accent-text" aria-hidden />
        <h1 id="portrait-title" className="text-xl font-bold">Turn your phone upright</h1>
        <p className="mt-2 text-ink-1">Auralis is designed for portrait mode. Your music will keep playing.</p>
      </div>
    </div>
  );
}
