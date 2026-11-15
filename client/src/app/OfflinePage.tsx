import { WifiOff } from 'lucide-react';
import { Link } from 'react-router';
import { buttonClasses } from '../ui/Button';

/** A useful landing screen after a previously visited app is opened offline. */
export function OfflinePage() {
  return (
    <section className="mx-auto flex max-w-lg flex-col items-center px-6 py-16 text-center" aria-labelledby="offline-title">
      <span className="mb-5 grid size-16 place-items-center rounded-2xl bg-accent-soft text-accent-text"><WifiOff size={32} aria-hidden /></span>
      <h1 id="offline-title" className="text-2xl font-bold">You&apos;re offline</h1>
      <p className="mt-3 text-ink-1">Your saved library is still here. Connect to search and stream music; tracks aren&apos;t downloaded for offline playback.</p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <Link className={buttonClasses({ variant: 'primary' })} to="/library">Open your library</Link>
        <button className={buttonClasses({ variant: 'secondary' })} onClick={() => window.location.reload()}>Try again</button>
      </div>
    </section>
  );
}
