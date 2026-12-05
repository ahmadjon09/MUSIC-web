import { t } from '../lib/i18n';
import { Link } from 'react-router';
import { buttonClasses } from '../ui/Button';
import { usePageTitle } from '../ui/Page';
import { EmptyState } from '../ui/States';

/** An address that is not a screen. Never a dead end: two ways out. */
export default function NotFound() {
  usePageTitle(t("Not found"), { noindex: true });
  return (
    <div className="pt-[var(--sat)]">
      <EmptyState
        title={t("That page doesn't exist")}
        body={t("The link may be old or mistyped. Here are two ways back to the music.")}
        action={
          <div className="flex flex-wrap justify-center gap-3">
            <Link to="/" className={buttonClasses({ variant: 'primary' })}>
              {t("Go home")}</Link>
            <Link to="/search" className={buttonClasses({ variant: 'secondary' })}>
              {t("Search")}</Link>
          </div>
        }
      />
    </div>
  );
}
