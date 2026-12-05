import { t } from '../lib/i18n';
import { useCharts } from '../data/queries';
import { PageHeader } from '../ui/Page';
import { useChartsMetadata } from '../lib/seo';
import { PullToRefresh } from '../ui/PullToRefresh';
import { TrackQueryList } from '../ui/TrackList';
import { Button } from '../ui/Button';
import { Link } from 'react-router';

export default function Charts() {
  useChartsMetadata();
  const query = useCharts();
  return (
    <div>
      <PullToRefresh onRefresh={() => query.refetch()} />
      <PageHeader title={t("Charts")} sub={t("What everyone is playing right now")} />
      <TrackQueryList
        query={query}
        label={t("Charts")}
        href="/charts"
        ranked
        empty={{ title: t("The charts are warming up"), body: t("Nothing here yet. Try again in a moment."), action: <Button onClick={() => void query.refetch()}>{t("Refresh")}</Button> }}
        footer={
          <p className="px-4 py-6 text-center text-[13px] text-ink-2">
            {t("That's the whole chart.")}<Link to="/genres" className="font-semibold text-accent-text">{t("Browse genres")}</Link> {t("for more.")}</p>
        }
      />
    </div>
  );
}
