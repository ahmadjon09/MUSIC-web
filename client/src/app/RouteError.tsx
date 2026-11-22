import { t } from '../lib/i18n';
import { useNavigate, useRouteError } from 'react-router';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/States';

/** A screen could not load (its code failed to download, usually: offline, or a deploy in between). */
export function RouteError() {
  const error = useRouteError();
  const navigate = useNavigate();
  console.error('[route]', error);
  return (
    <div className="grid min-h-dvh place-items-center bg-bg text-ink-0">
      <EmptyState
        title={t("Couldn't open that")}
        body={t("Check your connection and try again.")}
        action={
          <div className="flex gap-3">
            <Button variant="primary" onClick={() => window.location.reload()}>
              {t("Reload")}</Button>
            <Button onClick={() => navigate('/', { replace: true })}>{t("Go home")}</Button>
          </div>
        }
      />
    </div>
  );
}
