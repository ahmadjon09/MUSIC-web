import { Link } from 'react-router';
import { buttonClasses } from '../ui/Button';
import { usePageTitle } from '../ui/Page';
import { EmptyState } from '../ui/States';

/** An address that is not a screen. Never a dead end: two ways out. */
export default function NotFound() {
  usePageTitle('Not found');
  return (
    <div className="pt-[var(--sat)]">
      <EmptyState
        title="That page doesn't exist"
        body="The link may be old or mistyped. Here are two ways back to the music."
        action={
          <div className="flex flex-wrap justify-center gap-3">
            <Link to="/" className={buttonClasses({ variant: 'primary' })}>
              Go home
            </Link>
            <Link to="/search" className={buttonClasses({ variant: 'secondary' })}>
              Search
            </Link>
          </div>
        }
      />
    </div>
  );
}
