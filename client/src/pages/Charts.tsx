import { useCharts } from '../data/queries';
import { PageHeader, usePageTitle } from '../ui/Page';
import { PullToRefresh } from '../ui/PullToRefresh';
import { TrackQueryList } from '../ui/TrackList';
import { Button } from '../ui/Button';
import { Link } from 'react-router';

export default function Charts() {
  usePageTitle('Charts');
  const query = useCharts();
  return (
    <div>
      <PullToRefresh onRefresh={() => query.refetch()} />
      <PageHeader title="Charts" sub="What everyone is playing right now" />
      <TrackQueryList
        query={query}
        label="Charts"
        href="/charts"
        ranked
        empty={{ title: 'The charts are warming up', body: 'Nothing here yet. Try again in a moment.', action: <Button onClick={() => void query.refetch()}>Refresh</Button> }}
        footer={
          <p className="px-4 py-6 text-center text-[13px] text-ink-2">
            That&apos;s the whole chart. <Link to="/genres" className="font-semibold text-accent-text">Browse genres</Link> for more.
          </p>
        }
      />
    </div>
  );
}
